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
	"log/slog"
	"maps"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"slices"
	"strconv"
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
	// at its length limit (finish_reason "length") or the stream ended
	// without [DONE] or any finish_reason.
	ErrCut = errors.New("the model's answer broke off")
)

// ProviderError is a 4xx or 5xx answer, wrapped in ErrRefused, or in
// ErrUnreachable for a status worth a retry (retryable).
type ProviderError struct {
	// Status is the error's numeric code for an error sent inside a stream
	// that began with 200, 0 when it has none.
	Status  int
	Message string
	// retryAfter is the wait the provider's Retry-After asked for, 0 for none.
	retryAfter time.Duration
}

// providerStatus is the provider's HTTP status in err, 0 for none.
func providerStatus(err error) int {
	if pe, ok := errors.AsType[*ProviderError](err); ok {
		return pe.Status
	}
	return 0
}

// retryable reports a provider status that says "not now" rather than
// "never": a timeout, a rate limit, or a gateway or service unavailable.
// A 500 is the provider failing this request (Ollama's "no longer
// compatible … run 'ollama pull'"), which its words explain: refused.
func retryable(status int) bool {
	switch status {
	case http.StatusRequestTimeout, http.StatusTooManyRequests,
		http.StatusBadGateway, http.StatusServiceUnavailable, http.StatusGatewayTimeout:
		return true
	}
	return false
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

// retryWaits are the waits before each retry of a request the provider
// answered "not now" (retryable) before any content; a Retry-After takes a
// wait's place, capped at maxRetryWait.
var (
	retryWaits   = []time.Duration{2 * time.Second, 5 * time.Second}
	maxRetryWait = 30 * time.Second
)

// retryAfter reads a Retry-After header, seconds or an HTTP date; 0 for
// none, a date past or a value it cannot read.
func retryAfter(h string, now time.Time) time.Duration {
	if s, err := strconv.Atoi(h); err == nil {
		return time.Duration(max(s, 0)) * time.Second
	}
	if t, err := http.ParseTime(h); err == nil {
		return max(t.Sub(now), 0)
	}
	return 0
}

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
	maxRaw     = 1 << 20 // content including a leading <think> block
	maxMessage = 300
	// runawayLines identical lines in a row end an answer sent without its
	// token cap as cut: a recipe never repeats a line that often, a looping
	// model does until the provider's own limit.
	runawayLines = 30
	// thinkFactor times an answer's bound (answerTokens, four bytes a token)
	// bounds its reasoning deltas, as ErrTooLong: a model looping in thought
	// would hold its job slot until streamTimeout. 24 leaves qwen3's 32k
	// token thinking budget room at the smallest bound (1,500 tokens: 36k)
	// and stays under maxRaw, the bound of a <think> block in the content,
	// at the largest (8,000 tokens: 768 KB).
	thinkFactor = 24
	openThink   = "<think>"
	closeThink  = "</think>"
)

// Token caps of an answer (answerTokens).
const (
	baseAnswerTokens = 1500
	maxAnswerTokens  = 8000
	pageTokens       = 1000 // a dense printed page photo, as text
)

// answerTokens caps the answer to the user turn user: a recipe, a list or a
// few changes take a few hundred tokens, every line rewritten ("double every
// amount", a long page into a sparse recipe) about twice its own tokens as
// ops. Text counts four bytes a token. A refine sends it as max_tokens, and
// every answer's visible text ends as ErrTooLong past four bytes a token of
// it, even where max_tokens went unsent (reasoning would count against it)
// or unheeded: qwen3-vl:8b-instruct ran on for 17 minutes from four lines.
// answerTokens([]Part{{Text: 400 bytes}}) = 1700.
func answerTokens(user []Part) int {
	n := 0
	for _, p := range user {
		if p.Image != nil {
			n += pageTokens
		} else {
			n += len(p.Text) / 4
		}
	}
	return min(baseAnswerTokens+2*n, maxAnswerTokens)
}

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
	// Reason lets the model reason before it answers: a member's own text
	// and a list write keep every item that way, a page scan and a refine
	// lose their shape, so those ask for reasoning_effort "none".
	Reason bool
	// Schema is the JSON schema the answer must follow, sent as
	// response_format; nil asks for free text.
	Schema any
	// MaxTokens caps the answer, so a runaway ends as ErrCut; 0 leaves the
	// provider's limit. A model whose provider refused reasoning_effort may
	// think in the content, so it goes without the cap.
	MaxTokens int
	// trace is what a trace keeps of the input (TraceTo); nil, as for the
	// connection test, writes none.
	trace *traceInput
	// once asks a "not now" once: the owner's connection test shows it.
	once bool
}

// Client talks to OpenAI-compatible chat completion endpoints.
type Client struct {
	http    *http.Client
	mu      sync.Mutex
	refused map[string]map[string]time.Time // Model.key → optional field → when the provider refused it
	// failures holds each model's last failed task by Model.key.
	failures map[string]Failure
	// narrowing holds one slot per Model.key: one request
	// narrows a refusal at a time, the others reuse what it proved.
	narrowing map[string]chan struct{}
	now       func() time.Time // refusedFor's clock, a test's own
	traces    string           // TraceTo's folder, "" writes no trace
	version   string           // TraceTo's Rezepte build
	traceMu   sync.Mutex       // one trace written and pruned at a time
	traceWG   sync.WaitGroup
}

// optional are request fields a provider may refuse: a 400 that names one
// (or a 422, as some providers answer) drops it for that base URL and model
// for refusedFor. Refused lists these.
var optional = []string{"reasoning_effort", "temperature", "response_format", "max_tokens"}

// refusedFor is how long a refusal is remembered. One refusal is the only
// proof the client gets, and it may be a passing one: an OpenRouter upstream
// refusing for its own reason, "max_tokens … context length" from one long
// input. Forgetting it after a while costs one refused request; remembering
// it until a restart costs every member the field (reasoning_effort takes
// the cap with it). Asking for the same refusal twice instead would double
// every narrowing's probes.
const refusedFor = 6 * time.Hour

// rungs are optional plus the fallbacks a refused field steps down to before
// it goes: response_format's json_schema to json_object, max_tokens to
// max_completion_tokens (OpenAI's reasoning models). A rung in the refused
// memory is left out of the body.
var rungs = []string{"reasoning_effort", "temperature", "response_format", "json_object", "max_tokens", "max_completion_tokens"}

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
		refused:   map[string]map[string]time.Time{},
		failures:  map[string]Failure{},
		narrowing: map[string]chan struct{}{},
		now:       time.Now,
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
	ResponseFormat  any           `json:"response_format,omitempty"`
	MaxTokens       int           `json:"max_tokens,omitempty"`
	// MaxCompletionTokens carries the cap once max_tokens was refused.
	MaxCompletionTokens int `json:"max_completion_tokens,omitempty"`
}

type chatChunk struct {
	Choices []struct {
		Delta struct {
			Content chunkContent `json:"content"`
			// Reasoning is dropped, only its size counts (thinkFactor). Raw,
			// so a shape of its own never costs the chunk its content.
			Reasoning        json.RawMessage `json:"reasoning"`
			ReasoningContent json.RawMessage `json:"reasoning_content"`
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
// provider cut at its length limit, or a stream that ends without [DONE] or a
// finish_reason, returns its text together with ErrCut.
func (c *Client) Stream(ctx context.Context, m Model, req Request, onDelta func(string)) (string, error) {
	if c.traces == "" || req.trace == nil {
		out, _, err := c.ask(ctx, m, req, onDelta)
		return out, err
	}
	start := time.Now()
	var first time.Duration
	out, skip, err := c.ask(ctx, m, req, func(d string) {
		if first == 0 {
			first = time.Since(start)
		}
		onDelta(d)
	})
	c.trace(Trace{Model: m, Request: req, Answer: out, Err: err, FirstByte: first, Total: time.Since(start), skip: skip})
	return out, err
}

// ask is Stream without its trace. It also returns the optional fields the
// request it answers with left out, so a trace holds that body as sent.
func (c *Client) ask(ctx context.Context, m Model, req Request, onDelta func(string)) (string, map[string]bool, error) {
	for {
		skip := c.skips(m)
		out, err := c.retry(ctx, m, req, skip, onDelta)
		sent := sentOptional(req, skip)
		if rung := refusedField(err, sent); rung != "" {
			// A refused response_format costs a refine its schema: say so.
			slog.Warn("ai: the provider refused a field, asking without it", "field", rung, "model", m.ModelID)
			c.omit(m, rung)
			continue
		}
		if len(sent) == 0 || !refusal(err) {
			return out, skip, err
		}
		// One request narrows at a time: parallel first requests would each
		// probe, doubling the load against a rate limit. One that waited
		// asks again with what the other proved.
		slot := c.narrowSlot(m)
		select {
		case slot <- struct{}{}:
		case <-ctx.Done():
			return "", skip, fmt.Errorf("ai stream: %w", ctx.Err())
		}
		if !maps.Equal(c.skips(m), skip) {
			<-slot
			continue
		}
		out, try, err := c.narrow(ctx, m, req, skip, sent, err, onDelta)
		<-slot
		return out, try, err
	}
}

// skips is the set of rungs m's provider refused within refusedFor.
func (c *Client) skips(m Model) map[string]bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	skip := map[string]bool{}
	for r, at := range c.refused[m.key()] {
		if c.now().Sub(at) < refusedFor {
			skip[r] = true
		}
	}
	return skip
}

// narrowSlot is m's narrowing slot, made on first use.
func (c *Client) narrowSlot(m Model) chan struct{} {
	key := m.key()
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.narrowing[key] == nil {
		c.narrowing[key] = make(chan struct{}, 1)
	}
	return c.narrowing[key]
}

// narrow answers a refusal that named no field. A provider that rejects a
// value (reasoning_effort "none" from a model that always thinks) or the
// schema itself (anyOf, an enum's size) words it its own way. narrow asks
// again with one more sent rung left out each time (steps); the first
// request the provider answers (answered: whole, cut, empty or too long)
// proves the rung its step left out, and only that one is remembered. A
// step refused goes on to the next; refused throughout, the first refusal
// stands. A step never answered (a 429, a timeout) proves nothing and ends
// the narrowing with its own error: ask again later, not "refused".
func (c *Client) narrow(ctx context.Context, m Model, req Request, skip, sent map[string]bool, first error, onDelta func(string)) (string, map[string]bool, error) {
	try := maps.Clone(skip)
	for _, step := range steps(sent) {
		for _, r := range step {
			try[r] = true
		}
		out, err := c.retry(ctx, m, req, try, onDelta)
		if refusal(err) {
			continue
		}
		if !answered(err) {
			return out, try, err
		}
		for _, r := range step {
			slog.Warn("ai: the provider refused a field, asking without it", "field", r, "model", m.ModelID)
			c.omit(m, r)
		}
		return out, try, err
	}
	return "", skip, first
}

// steps are the rungs narrow leaves out, one step per request and each on
// top of the last, so the last request is bare: reasoning_effort (the cap
// goes with it), the schema for json_object, json_object, temperature, and
// the cap where reasoning_effort went unsent. Never more than four.
func steps(sent map[string]bool) [][]string {
	var out [][]string
	for _, r := range []string{"reasoning_effort", "response_format", "json_object", "temperature"} {
		if sent[r] || r == "json_object" && sent["response_format"] {
			out = append(out, []string{r})
		}
	}
	if !sent["reasoning_effort"] && (sent["max_tokens"] || sent["max_completion_tokens"]) {
		out = append(out, []string{"max_tokens", "max_completion_tokens"})
	}
	return out
}

// sentOptional is the set of rungs req carries without skip.
func sentOptional(req Request, skip map[string]bool) map[string]bool {
	cr := chatBody(Model{}, Request{Reason: req.Reason, Schema: req.Schema, MaxTokens: req.MaxTokens}, skip)
	format, _ := cr.ResponseFormat.(map[string]any)
	sent := map[string]bool{
		"temperature": cr.Temperature != nil, "reasoning_effort": cr.ReasoningEffort != "",
		"response_format": format["type"] == "json_schema", "json_object": format["type"] == "json_object",
		"max_tokens": cr.MaxTokens != 0, "max_completion_tokens": cr.MaxCompletionTokens != 0,
	}
	maps.DeleteFunc(sent, func(_ string, on bool) bool { return !on })
	return sent
}

// omit sends m's requests without the optional field, after a provider
// refused it.
func (c *Client) omit(m Model, field string) {
	key := m.key()
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.refused[key] == nil {
		c.refused[key] = map[string]time.Time{}
	}
	c.refused[key][field] = c.now()
}

// Refused lists the optional fields m's provider refused within refusedFor,
// in optional's order; never nil.
func (c *Client) Refused(m Model) []string {
	skip := c.skips(m)
	out := []string{}
	for _, f := range optional {
		if skip[f] {
			out = append(out, f)
		}
	}
	return out
}

// forget forgets every refusal and failure after the owner saved or removed
// a model: the next request proves anew what the provider takes, and the
// next task speaks for the model anew.
func (c *Client) forget() {
	c.mu.Lock()
	defer c.mu.Unlock()
	clear(c.refused)
	clear(c.failures)
}

// answered reports whether the provider took the request and answered,
// whole or not.
func answered(err error) bool {
	return err == nil || errors.Is(err, ErrCut) || errors.Is(err, ErrEmpty) || errors.Is(err, ErrTooLong)
}

// transient reports a connection that failed on the way, not a provider's
// answer: refused at dial (a restarting Ollama), reset, or closed before or
// during the response. A refused address, a redirect or a timeout is not.
func transient(err error) bool {
	return errors.Is(err, ErrUnreachable) && (errors.Is(err, syscall.ECONNREFUSED) ||
		errors.Is(err, syscall.ECONNRESET) || errors.Is(err, io.EOF) || errors.Is(err, io.ErrUnexpectedEOF))
}

// refusal reports a 400 or 422, the answer to a request the provider
// will not take as sent.
func refusal(err error) bool {
	s := providerStatus(err)
	return s == http.StatusBadRequest || s == http.StatusUnprocessableEntity
}

// refusedField names the sent rung a 400 or 422 complains about: json_object
// travels as response_format, so a refusal naming that field takes it too.
func refusedField(err error, sent map[string]bool) string {
	pe, ok := errors.AsType[*ProviderError](err)
	if !ok || !refusal(err) {
		return ""
	}
	for _, r := range rungs {
		field := r
		if r == "json_object" {
			field = "response_format"
		}
		if sent[r] && strings.Contains(pe.Message, field) {
			return r
		}
	}
	return ""
}

// retry is stream, asked again after a wait while the provider answers
// "not now" or the connection failed (transient) before any content,
// len(retryWaits) times at most. Content already shown is never asked for
// twice.
func (c *Client) retry(ctx context.Context, m Model, req Request, skip map[string]bool, onDelta func(string)) (string, error) {
	for i := 0; ; i++ {
		shown := false
		out, err := c.stream(ctx, m, req, skip, func(d string) { shown = true; onDelta(d) })
		pe, ok := errors.AsType[*ProviderError](err)
		again := ok && retryable(pe.Status) || !ok && transient(err)
		if shown || req.once || i == len(retryWaits) || !again {
			return out, err
		}
		wait := retryWaits[i]
		if ok && pe.retryAfter > 0 {
			wait = min(pe.retryAfter, maxRetryWait)
		}
		slog.Warn("ai: the provider is busy, asking again", "status", providerStatus(err), "cause", cause(err), "wait", wait, "model", m.ModelID)
		t := time.NewTimer(wait)
		select {
		case <-ctx.Done():
			t.Stop()
			return "", fmt.Errorf("ai stream: %w", ctx.Err())
		case <-t.C:
		}
	}
}

func (c *Client) stream(ctx context.Context, m Model, req Request, skip map[string]bool, onDelta func(string)) (string, error) {
	cr := chatBody(m, req, skip)
	body, err := json.Marshal(cr)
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
		pe := providerError(resp.StatusCode, raw)
		pe.retryAfter = retryAfter(resp.Header.Get("Retry-After"), time.Now())
		return "", fmt.Errorf("%w: %w", sentinel, pe)
	}

	t := thinkFilter{max: 4 * answerTokens(req.User)}
	// guard: the request wanted a cap it went without, so a model looping
	// on one line is cut here (runawayLines).
	guard := req.MaxTokens > 0 && cr.MaxTokens == 0 && cr.MaxCompletionTokens == 0
	think, maxThink := 0, thinkFactor*t.max
	var tail, last string
	repeats := 0
	// done: [DONE] or a finish_reason arrived. A stream that just ends was
	// dropped on the way, so its text is a part and counts as cut.
	cut, done := false, false
	sc := bufio.NewScanner(r)
	sc.Buffer(make([]byte, 0, 64<<10), maxRaw)
	for sc.Scan() {
		data, ok := strings.CutPrefix(sc.Text(), "data:")
		data = strings.TrimSpace(data)
		if data == "[DONE]" {
			done = true
			break
		}
		var chunk chatChunk
		if !ok || json.Unmarshal([]byte(data), &chunk) != nil {
			continue // blank lines, comments, event names
		}
		if len(chunk.Error) > 0 && string(chunk.Error) != "null" {
			pe := providerError(0, []byte(data))
			sentinel := ErrRefused
			if retryable(pe.Status) {
				sentinel = ErrUnreachable
			}
			return "", fmt.Errorf("%w: %w", sentinel, pe)
		}
		var text strings.Builder
		for _, ch := range chunk.Choices {
			if think += len(ch.Delta.Reasoning) + len(ch.Delta.ReasoningContent); think > maxThink {
				return "", fmt.Errorf("%w: thought past %d bytes", ErrTooLong, maxThink)
			}
			text.WriteString(string(ch.Delta.Content))
			cut = cut || ch.FinishReason == "length"
			done = done || ch.FinishReason != ""
		}
		d, err := t.add(text.String())
		if err != nil {
			return "", err
		}
		if d != "" {
			onDelta(d)
		}
		if guard {
			tail += d
			for {
				line, rest, ok := strings.Cut(tail, "\n")
				if !ok {
					break
				}
				tail = rest
				if line = strings.TrimSpace(line); line == "" {
					continue
				}
				if line != last {
					last, repeats = line, 0
				}
				if repeats++; repeats >= runawayLines {
					return t.text(), ErrCut
				}
			}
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
	if cut || !done {
		return t.text(), ErrCut
	}
	if t.text() == "" {
		return "", ErrEmpty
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
		// Reading a page wants no invention. A photo or a schema reads at
		// 0: the eval measured a refine's worst run 27 → 30 of 38 and the
		// German pages 2 → 3 of 3; text keeps 0.2.
		t := 0.2
		if req.Schema != nil || slices.ContainsFunc(req.User, func(p Part) bool { return p.Image != nil }) {
			t = 0
		}
		cr.Temperature = &t
	}
	if !skip["reasoning_effort"] && !req.Reason {
		cr.ReasoningEffort = "none"
	}
	switch {
	case req.Schema == nil:
	case !skip["response_format"]:
		cr.ResponseFormat = map[string]any{"type": "json_schema", "json_schema": map[string]any{"name": "answer", "strict": true, "schema": req.Schema}}
	case !skip["json_object"]:
		cr.ResponseFormat = map[string]any{"type": "json_object"}
	}
	switch {
	case skip["reasoning_effort"]:
	case !skip["max_tokens"]:
		cr.MaxTokens = req.MaxTokens
	case !skip["max_completion_tokens"]:
		cr.MaxCompletionTokens = req.MaxTokens
	}
	return cr
}

// Body is the body Stream first sends for req to m, before a provider
// refuses a field: the eval keys its answer cache on it.
func Body(m Model, req Request) ([]byte, error) {
	b, err := json.Marshal(chatBody(m, req, nil))
	if err != nil {
		return nil, fmt.Errorf("encode chat request: %w", err)
	}
	return b, nil
}

// providerError reads an OpenAI-style {"error":{"message":…}}, an Ollama
// {"error":"…"} or falls back to the raw body. Without a status (an error
// inside a 200 stream) a numeric error.code is the status: OpenRouter sends
// the upstream's 502 there.
func providerError(status int, raw []byte) *ProviderError {
	var e struct {
		Error json.RawMessage `json:"error"`
	}
	msg := strings.TrimSpace(string(raw))
	if json.Unmarshal(raw, &e) == nil && len(e.Error) > 0 {
		var obj struct {
			Message string          `json:"message"`
			Code    json.RawMessage `json:"code"`
		}
		var s string
		if json.Unmarshal(e.Error, &obj) == nil && status == 0 {
			_ = json.Unmarshal(obj.Code, &status) // a string code ("invalid_api_key") leaves 0
		}
		if obj.Message != "" {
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
	max      int // bytes of visible text before ErrTooLong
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
	if len(s)-f.start > f.max {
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
