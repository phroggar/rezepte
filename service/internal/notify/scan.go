package notify

import (
	"context"
	"errors"
	"log/slog"
	"net/url"
	"strings"

	"github.com/s-frei/rezepte/service/internal/ai"
	"github.com/s-frei/rezepte/service/internal/mail"
	"github.com/s-frei/rezepte/service/internal/push"
)

// ScanFinished pushes userID that their scan j ended, done or failed. A job
// of the member's own text (j.Text) speaks of writing, never of a scan.
// It is ai.Jobs' OnDone, which skips a scan the member already took.
func (s *Service) ScanFinished(userID string, j ai.ScanJob) {
	detach(context.Background(), "scan notification", func(ctx context.Context) { s.pushScan(ctx, userID, j) })
}

func (s *Service) pushScan(ctx context.Context, userID string, j ai.ScanJob) {
	if !s.wanted(ctx, userID, KindScanDone, ChannelPush) {
		return
	}
	to, err := s.users.ByID(ctx, userID)
	if err != nil {
		slog.WarnContext(ctx, "push: scan push failed", "user", userID, "err", err)
		return
	}
	state := "done"
	if j.State == ai.StateFailed {
		state = "failed"
	}
	kind := "mail_push_scan_"
	if j.Text != "" {
		kind = "mail_push_write_"
	}
	bodyKey := kind + state + "_body"
	if state == "done" && strings.TrimSpace(j.Title) == "" {
		bodyKey += "_untitled"
	}
	title, err1 := mail.Text(to.Locale, kind+state+"_title", nil)
	body, err2 := mail.Text(to.Locale, bodyKey, map[string]string{"title": j.Title})
	if err := errors.Join(err1, err2); err != nil {
		slog.WarnContext(ctx, "push: scan push failed", "user", userID, "err", err)
		return
	}
	s.pusher.SendToUser(ctx, userID, push.Message{
		Kind: string(KindScanDone), Title: title, Body: body,
		URL: "/import?scan=" + url.QueryEscape(j.ID), Tag: "scan:" + j.ID,
	})
}
