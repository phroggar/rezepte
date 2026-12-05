package ai

import (
	"bufio"
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"maps"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"strings"
	"sync"
	"syscall"
	"time"
)

// Errors Stream returns.
var (
	ErrUnreachable = errors.New("the model's address cannot be reached")
	ErrRefused     = errors.New("the model's provider refused the request")
	ErrTimeout     = errors.New("the model stopped answering")
	ErrTooLong     = errors.New("the model's answer is too long")
	ErrEmpty       = errors.New("the model answered nothing")
	// ErrCut comes with the text so far when the provider ended the answer
	// at its length limit (finish_reason "length").
	ErrCut = errors.New("the model's answer was cut at its length limit")
)

// ProviderError is a 4xx or 5xx answer, wrapped in ErrRefused, or in
// ErrUnreachable for a status worth a retry (retryable).
type ProviderError struct {
	// Status is 0 for an error sent inside a stream that began with 200.
	Status  int
	Message string
}

// providerStatus is the provider's HTTP status in err, 0 for none.
func providerStatus(err error) int {
	if pe, ok := errors.AsType[*ProviderError](err); ok {
		return pe.Status
	}
	return 0
}

// retryable reports a provider status that says "not now" rather than
// "never": a timeout, a rate limit or the provider's own fault.
func retryable(status int) bool {
	return status == http.StatusRequestTimeout || status == http.StatusTooManyRequests || status >= 500
}

// cause is the reason behind an unreachable or timed-out request without
// the sentinel's words, "" for any other error: a provider's message may
// quote the prompt, so it never reaches the log this way.
func cause(err error) string {
	if _, provider := errors.AsType[*ProviderError](err); provider || (!errors.Is(err, ErrUnreachable) && !errors.Is(err, ErrTimeout)) {
		return ""
	}
	if ue, ok := errors.AsType[*url.Error](err); ok {
		err = ue.Err
	}
	msg := err.Error()
	for _, s := range []error{ErrUnreachable, ErrTimeout} {
		msg = strings.TrimPrefix(msg, s.Error()+": ")
	}
	if r := []rune(msg); len(r) > maxMessage {
		msg = string(r[:maxMessage])
	}
	return msg
}

func (e *ProviderError) Error() string {
	if e.Status == 0 {
		return "provider answered: " + e.Message
	}
	return fmt.Sprintf("provider answered %d: %s", e.Status, e.Message)
}

// firstByteTimeout applies until the first byte of the response body: a
// local model reads photos silently for minutes. idleTimeout applies after.
// streamTimeout caps the whole stream: a provider that only sends
// keep-alives would otherwise hold a scan slot forever.
var (
	firstByteTimeout = 30 * time.Minute
	idleTimeout      = 10 * time.Minute
	streamTimeout    = 2 * time.Hour
)

// awsMetadataV6 is the EC2 metadata service's IPv6 address: not link-local,
// but as much a cloud metadata endpoint as 169.254.169.254.
var awsMetadataV6 = netip.MustParseAddr("fd00:ec2::254")

// refusedAddr reports whether the client never dials ip: a link-local
// address (cloud metadata) or awsMetadataV6. isLocal asks it first, so a
// refused address never reads as the owner's network.
func refusedAddr(ip netip.Addr) bool {
	ip = ip.Unmap()
	return ip.IsLinkLocalUnicast() || ip.IsLinkLocalMulticast() || ip == awsMetadataV6
}

const (
	maxAnswer  = 64 << 10
	maxRaw     = 1 << 20 // content including a leading <think> block
	maxMessage = 300
	openThink  = "<think>"
	closeThink = "</think>"
)

// Part is one piece of the user message: exactly one of Text or Image.
type Part struct {
	Text  string
	Image []byte
	MIME  string
}

// Request is one chat turn.
type Request struct {
	System string
	User   []Part
}

// Client talks to OpenAI-compatible chat completion endpoints.
type Client struct {
	http    *http.Client
	mu      sync.Mutex
	refused map[string]map[string]bool // base URL + model id → optional fields the provider refused
}

// optional are request fields a provider may refuse: a 400 that names one
// (or a 422, as some providers answer) drops it for that base URL and model
// until a restart.
var optional = []string{"reasoning_effort", "temperature"}

// NewClient returns a client that uses no proxy, follows no redirect and
// refuses link-local addresses (cloud metadata). Loopback and private
// ranges stay allowed: a local Ollama is the common case.
func NewClient() *Client {
	dialer := &net.Dialer{Timeout: 30 * time.Second, Control: refuseLinkLocal}
	return &Client{
		http: &http.Client{
			Transport:     &http.Transport{DialContext: dialer.DialContext, ForceAttemptHTTP2: true, TLSHandshakeTimeout: 30 * time.Second},
			CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
		},
		refused: map[string]map[string]bool{},
	}
}

func refuseLinkLocal(_, address string, _ syscall.RawConn) error {
	host, _, err := net.SplitHostPort(address)
	if err != nil {
		return fmt.Errorf("split %q: %w", address, err)
	}
	if ip, err := netip.ParseAddr(host); err != nil || refusedAddr(ip) {
		return fmt.Errorf("refusing link-local address %s", host)
	}
	return nil
}

type contentPart struct {
	Type     string    `json:"type"`
	Text     string    `json:"text,omitempty"`
	ImageURL *imageURL `json:"image_url,omitempty"`
}

type imageURL struct {
	URL string `json:"url"`
}

type chatMessage struct {
	Role    string `json:"role"`
	Content any    `json:"content"`
}

type chatRequest struct {
	Model           string        `json:"model"`
	Messages        []chatMessage `json:"messages"`
	Stream          bool          `json:"stream"`
	Temperature     *float64      `json:"temperature,omitempty"`
	ReasoningEffort string        `json:"reasoning_effort,omitempty"`
}

type chatChunk struct {
	Choices []struct {
		Delta struct {
			Content chunkContent `json:"content"`
		} `json:"delta"`
		FinishReason string `json:"finish_reason"`
	} `json:"choices"`
	Error json.RawMessage `json:"error"`
}

// chunkContent is a delta's content: a string, or (Mistral) a list of
// parts of which only the text ones count.
type chunkContent string

func (c *chunkContent) UnmarshalJSON(b []byte) error {
	var s string
	if json.Unmarshal(b, &s) == nil {
		*c = chunkContent(s)
		return nil
	}
	var parts []struct {
		Type string `json:"type"`
		Text string `json:"text"`
	}
	if err := json.Unmarshal(b, &parts); err != nil {
		return fmt.Errorf("delta content: %w", err)
	}
	var out strings.Builder
	for _, p := range parts {
		if p.Type == "text" {
			out.WriteString(p.Text)
		}
	}
	*c = chunkContent(out.String())
	return nil
}

// Stream sends req to m and reads the streamed answer. It returns the whole
// content with a leading <think> block stripped and calls onDelta per content
// chunk after stripping. Reasoning deltas are dropped. An answer the
// provider cut at its length limit returns its text together with ErrCut.
func (c *Client) Stream(ctx context.Context, m Model, req Request, onDelta func(string)) (string, error) {
	key := m.BaseURL + "\x00" + m.ModelID
	for {
		c.mu.Lock()
		skip := maps.Clone(c.refused[key])
		c.mu.Unlock()
		out, err := c.stream(ctx, m, req, skip, onDelta)
		name := refusedField(err, skip)
		if name == "" {
			return out, err
		}
		c.mu.Lock()
		if c.refused[key] == nil {
			c.refused[key] = map[string]bool{}
		}
		c.refused[key][name] = true
		c.mu.Unlock()
	}
}

// refusedField names the optional field a 400 or 422 complains about, if it
// was sent.
func refusedField(err error, skip map[string]bool) string {
	pe, ok := errors.AsType[*ProviderError](err)
	if !ok || (pe.Status != http.StatusBadRequest && pe.Status != http.StatusUnprocessableEntity) {
		return ""
	}
	for _, f := range optional {
		if !skip[f] && strings.Contains(pe.Message, f) {
			return f
		}
	}
	return ""
}

func (c *Client) stream(ctx context.Context, m Model, req Request, skip map[string]bool, onDelta func(string)) (string, error) {
	body, err := json.Marshal(chatBody(m, req, skip))
	if err != nil {
		return "", fmt.Errorf("encode chat request: %w", err)
	}
	// One timer is both deadlines: it starts at firstByteTimeout and every
	// read of the body resets it to idleTimeout.
	rctx, cancel := context.WithCancelCause(ctx)
	defer cancel(nil)
	timeout := func() { cancel(ErrTimeout) }
	timer := time.AfterFunc(firstByteTimeout, timeout)
	defer timer.Stop()
	total := time.AfterFunc(streamTimeout, timeout)
	defer total.Stop()
	fail := func(err error, otherwise error) error {
		if ctx.Err() != nil {
			return fmt.Errorf("ai stream: %w", ctx.Err())
		}
		if errors.Is(context.Cause(rctx), ErrTimeout) {
			// not %w: a timeout must not read as the caller's context.Canceled
			return fmt.Errorf("%w: %s", ErrTimeout, err.Error())
		}
		return fmt.Errorf("%w: %w", otherwise, err)
	}

	hreq, err := http.NewRequestWithContext(rctx, http.MethodPost, endpoint(m.BaseURL, "/chat/completions"), bytes.NewReader(body))
	if err != nil {
		return "", fmt.Errorf("%w: %w", ErrUnreachable, err)
	}
	hreq.Header.Set("Content-Type", "application/json")
	hreq.Header.Set("Accept", "text/event-stream")
	if m.Key != "" {
		hreq.Header.Set("Authorization", "Bearer "+m.Key)
	}
	resp, err := c.http.Do(hreq)
	if err != nil {
		// The error names the URL, which goes to the log: a query may hold a
		// secret some provider takes there.
		if ue, ok := errors.AsType[*url.Error](err); ok {
			if before, _, found := strings.Cut(ue.URL, "?"); found {
				ue.URL = before + "?…"
			}
		}
		return "", fail(err, ErrUnreachable)
	}
	defer func() { _ = resp.Body.Close() }()
	if resp.StatusCode >= 300 && resp.StatusCode < 400 {
		return "", fmt.Errorf("%w: redirected with %d", ErrUnreachable, resp.StatusCode)
	}
	r := &resetReader{r: resp.Body, timer: timer}
	if resp.StatusCode >= 400 {
		raw, _ := io.ReadAll(io.LimitReader(r, 64<<10))
		sentinel := ErrRefused
		if retryable(resp.StatusCode) {
			sentinel = ErrUnreachable
		}
		return "", fmt.Errorf("%w: %w", sentinel, providerError(resp.StatusCode, raw))
	}

	var t thinkFilter
	cut := false
	sc := bufio.NewScanner(r)
	sc.Buffer(make([]byte, 0, 64<<10), maxRaw)
	for sc.Scan() {
		data, ok := strings.CutPrefix(sc.Text(), "data:")
		data = strings.TrimSpace(data)
		if data == "[DONE]" {
			break
		}
		var chunk chatChunk
		if !ok || json.Unmarshal([]byte(data), &chunk) != nil {
			continue // blank lines, comments, event names
		}
		if len(chunk.Error) > 0 && string(chunk.Error) != "null" {
			return "", fmt.Errorf("%w: %w", ErrRefused, providerError(0, []byte(data)))
		}
		var text strings.Builder
		for _, ch := range chunk.Choices {
			text.WriteString(string(ch.Delta.Content))
			cut = cut || ch.FinishReason == "length"
		}
		d, err := t.add(text.String())
		if err != nil {
			return "", err
		}
		if d != "" {
			onDelta(d)
		}
	}
	if err := sc.Err(); err != nil {
		if errors.Is(err, bufio.ErrTooLong) {
			return "", fmt.Errorf("%w: %w", ErrTooLong, err)
		}
		return "", fail(err, ErrUnreachable)
	}
	if ctx.Err() != nil {
		return "", fmt.Errorf("ai stream: %w", ctx.Err())
	}
	if t.text() == "" {
		return "", ErrEmpty
	}
	if cut {
		return t.text(), ErrCut
	}
	return t.text(), nil
}

func chatBody(m Model, req Request, skip map[string]bool) chatRequest {
	parts := make([]contentPart, 0, len(req.User))
	for _, p := range req.User {
		if p.Image != nil {
			parts = append(parts, contentPart{Type: "image_url", ImageURL: &imageURL{
				URL: "data:" + p.MIME + ";base64," + base64.StdEncoding.EncodeToString(p.Image),
			}})
		} else {
			parts = append(parts, contentPart{Type: "text", Text: p.Text})
		}
	}
	var msgs []chatMessage
	if req.System != "" {
		msgs = append(msgs, chatMessage{Role: "system", Content: req.System})
	}
	cr := chatRequest{Model: m.ModelID, Messages: append(msgs, chatMessage{Role: "user", Content: parts}), Stream: true}
	if !skip["temperature"] {
		t := 0.2 // reading a page wants no invention
		cr.Temperature = &t
	}
	if !skip["reasoning_effort"] {
		cr.ReasoningEffort = "none"
	}
	return cr
}

// providerError reads an OpenAI-style {"error":{"message":…}}, an Ollama
// {"error":"…"} or falls back to the raw body.
func providerError(status int, raw []byte) *ProviderError {
	var e struct {
		Error json.RawMessage `json:"error"`
	}
	msg := strings.TrimSpace(string(raw))
	if json.Unmarshal(raw, &e) == nil && len(e.Error) > 0 {
		var obj struct {
			Message string `json:"message"`
		}
		var s string
		if json.Unmarshal(e.Error, &obj) == nil && obj.Message != "" {
			msg = obj.Message
		} else if json.Unmarshal(e.Error, &s) == nil && s != "" {
			msg = s
		}
	}
	if r := []rune(msg); len(r) > maxMessage {
		msg = string(r[:maxMessage])
	}
	return &ProviderError{Status: status, Message: msg}
}

// resetReader pushes the idle deadline out on every byte received.
type resetReader struct {
	r     io.Reader
	timer *time.Timer
}

func (r *resetReader) Read(p []byte) (int, error) {
	n, err := r.r.Read(p)
	if n > 0 {
		r.timer.Reset(idleTimeout)
	}
	return n, err
}

// thinkFilter holds back content while it is, or may still become, a
// leading <think> block, so onDelta never sees thinking.
type thinkFilter struct {
	raw      strings.Builder
	closeEnd int // end of </think>, 0 until found
	start    int // where the visible text begins, once decided
	sent     int
	decided  bool
}

// add appends a content chunk and returns the newly visible text.
func (f *thinkFilter) add(chunk string) (string, error) {
	prev := f.raw.Len()
	f.raw.WriteString(chunk)
	s := f.raw.String()
	if len(s) > maxRaw {
		return "", ErrTooLong
	}
	if !f.decided {
		t := strings.TrimLeft(s, " \t\r\n")
		switch {
		case strings.HasPrefix(openThink, t):
			// may still open a think block
		case strings.HasPrefix(t, openThink):
			if f.closeEnd == 0 {
				// search only the new tail so a long think stays linear
				from := max(len(s)-len(t)+len(openThink), prev-len(closeThink)+1)
				if i := strings.Index(s[from:], closeThink); i >= 0 {
					f.closeEnd = from + i + len(closeThink)
				}
			}
			if f.closeEnd > 0 {
				if v := strings.TrimLeft(s[f.closeEnd:], " \t\r\n"); v != "" {
					f.decided, f.start = true, len(s)-len(v)
				}
			}
		default:
			f.decided = true
		}
		f.sent = f.start
	}
	if !f.decided {
		return "", nil
	}
	if len(s)-f.start > maxAnswer {
		return "", ErrTooLong
	}
	d := s[f.sent:]
	f.sent = len(s)
	return d, nil
}

func (f *thinkFilter) text() string {
	if !f.decided {
		return ""
	}
	return f.raw.String()[f.start:]
}
