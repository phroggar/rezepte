// Command rezepte runs the Rezepte service.
package main

import (
	"context"
	"database/sql"
	"errors"
	"flag"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"runtime"
	"strings"
	"syscall"
	"text/tabwriter"
	"time"

	// The zone database, so TZ works in the distroless image, which has
	// none: mails show times in the server's zone.
	_ "time/tzdata"

	"github.com/s-frei/rezepte/service/internal/ai"
	"github.com/s-frei/rezepte/service/internal/auth"
	"github.com/s-frei/rezepte/service/internal/avatar"
	"github.com/s-frei/rezepte/service/internal/config"
	"github.com/s-frei/rezepte/service/internal/db"
	"github.com/s-frei/rezepte/service/internal/db/sqlc"
	"github.com/s-frei/rezepte/service/internal/demo"
	"github.com/s-frei/rezepte/service/internal/httpserver"
	"github.com/s-frei/rezepte/service/internal/image"
	"github.com/s-frei/rezepte/service/internal/mail"
	"github.com/s-frei/rezepte/service/internal/mailapi"
	"github.com/s-frei/rezepte/service/internal/mcpserver"
	"github.com/s-frei/rezepte/service/internal/mealplan"
	"github.com/s-frei/rezepte/service/internal/notify"
	"github.com/s-frei/rezepte/service/internal/oidc"
	"github.com/s-frei/rezepte/service/internal/pdf"
	"github.com/s-frei/rezepte/service/internal/pdf/typstbin"
	"github.com/s-frei/rezepte/service/internal/preview"
	"github.com/s-frei/rezepte/service/internal/push"
	"github.com/s-frei/rezepte/service/internal/recipe"
	"github.com/s-frei/rezepte/service/internal/recipeimport"
	"github.com/s-frei/rezepte/service/internal/settings"
	"github.com/s-frei/rezepte/service/internal/share"
	"github.com/s-frei/rezepte/service/internal/shopping"
	"github.com/s-frei/rezepte/service/internal/tokenapi"
	"github.com/s-frei/rezepte/service/internal/transfer"
	"github.com/s-frei/rezepte/service/internal/update"
	"github.com/s-frei/rezepte/service/internal/user"
	"github.com/s-frei/rezepte/service/internal/userapi"
	"github.com/s-frei/rezepte/service/internal/web"
)

// sweepInterval is how often expired sessions are swept from the database
// in the background, in addition to the sweep at boot.
const sweepInterval = 24 * time.Hour

// shareSweepInterval is how often public links whose own expiry has passed
// are deleted, and staged comment photos nobody sent. Expired links serve
// nothing from that moment on; the sweep only removes the rows.
const shareSweepInterval = time.Hour

// shutdownWait bounds a stop, counted from the signal: the server's wait
// for open requests, a digest run handing over its mails, the mail queue
// and pushes being sent. Container runtimes kill a process 10 seconds after
// asking it to stop, so it fits in that by default; a mail cut off is
// marked as not sent in the history at the next start.
const shutdownWait = 8 * time.Second

// serverWait is the part of shutdownWait open requests get, counted from
// the same signal; what is left goes to the digest, the mail queue and push,
// so one slow request (a PDF, a large import) cannot use up their time.
const serverWait = 5 * time.Second

// version is the build version, set with -ldflags "-X main.version=...".
// A plain `go build` leaves it at "dev", which is what a development binary
// should report.
var version = "dev"

func main() {
	if err := run(); err != nil {
		// Before the logger is set up, slog's default still writes to stderr.
		slog.Error("rezepte: start failed", "err", err)
		os.Exit(1)
	}
}

// healthcheck asks the instance listening on addr whether it is serving. It
// exists so the container image can declare a HEALTHCHECK: the runtime image is
// distroless, with no shell and no curl for one to call, so the binary has to
// be able to probe itself.
func healthcheck(addr string) error {
	// REZEPTE_ADDR is an address, not a port, and usually names every
	// interface (":8060"). The probe runs inside the same container, so it
	// asks the loopback one rather than guessing a routable address.
	local, err := config.LocalAddr(addr, "127.0.0.1")
	if err != nil {
		return err
	}
	url := "http://" + local + "/healthz"

	// Shorter than the HEALTHCHECK --timeout in the Dockerfile, so a hung
	// server is reported as unhealthy rather than killed mid-probe.
	client := &http.Client{Timeout: 3 * time.Second}
	resp, err := client.Get(url)
	if err != nil {
		return fmt.Errorf("probe %s: %w", url, err)
	}
	defer func() { _ = resp.Body.Close() }()

	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("probe %s: status %d", url, resp.StatusCode)
	}
	return nil
}

func run() error {
	demoMode := flag.Bool("demo", false, "fill an empty instance with sample recipes and, without REZEPTE_ADMIN_PASSWORD, a demo admin")
	demoOIDCIssuer := flag.String("demo-oidc-issuer", "", "with -demo, link the demo member jonas to his Dex identity at this issuer; the provider itself is configured through the settings API")
	demoNow := flag.String("demo-now", "", "with -demo, date the samples, their comments and the demo tokens from this RFC 3339 instant instead of now (for reproducible screenshots)")
	showVersion := flag.Bool("version", false, "print the version and exit")
	probeHealth := flag.Bool("healthcheck", false, "probe this instance's own /healthz and exit non-zero if it does not answer")
	resetOwner := flag.Bool("reset-superadmin-password", false,
		"set the instance owner's password from REZEPTE_ADMIN_PASSWORD and exit; the server does not start")
	downTo := flag.Int64("migrate-down-to", 0,
		"roll the database back to this migration, dropping what later ones added, and exit; the server does not start")
	flag.Parse()
	migrateDown := false
	flag.Visit(func(f *flag.Flag) { migrateDown = migrateDown || f.Name == "migrate-down-to" })
	if migrateDown && *resetOwner {
		return errors.New("-migrate-down-to and -reset-superadmin-password each exit when done: run them one at a time")
	}

	if *showVersion {
		fmt.Println(version)
		return nil
	}

	cfg, err := config.Load()
	if err != nil {
		return err
	}

	// Before anything touches the data directory or the database: this runs as
	// a second process inside a container whose first process owns both.
	if *probeHealth {
		return healthcheck(cfg.Addr)
	}

	demoDefaults := useDemoDefaults(*demoMode, *resetOwner, cfg.AdminPassword)
	if demoDefaults {
		cfg.AdminUser, cfg.AdminPassword = demo.AdminUser, demo.AdminPassword
	}
	logger := newLogger(cfg)
	slog.SetDefault(logger)
	if cfg.CookiesWithoutSecure() {
		logger.Warn("config: REZEPTE_PUBLIC_URL is https but REZEPTE_SECURE_COOKIES is off, so sign-in cookies also travel over plain http; set REZEPTE_SECURE_COOKIES=true unless the instance is also opened over plain http")
	}
	if !*resetOwner && !migrateDown {
		logger.Info("rezepte: starting", "version", version, "dataDir", cfg.DataDir)
	}

	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()

	dbPath := filepath.Join(cfg.DataDir, "rezepte.db")
	// Opening a missing file creates an empty database, which has nothing to
	// undo: a mistyped REZEPTE_DATA_DIR would read as success.
	if _, err := os.Stat(dbPath); migrateDown && err != nil {
		return fmt.Errorf("no Rezepte database at %s: check REZEPTE_DATA_DIR: %w", dbPath, err)
	}
	if err := os.MkdirAll(cfg.DataDir, 0o750); err != nil {
		return fmt.Errorf("create data dir: %w", err)
	}
	conn, err := db.Open(ctx, dbPath)
	if err != nil {
		return err
	}
	defer conn.Close()
	if migrateDown {
		undone, err := db.MigrateDownTo(ctx, conn, *downTo)
		for _, v := range undone {
			logger.Info("db: migration undone", "version", v)
		}
		if err != nil {
			return err
		}
		logger.Info("db: migrated down", "version", *downTo, "undone", len(undone))
		return nil
	}
	if err := db.Migrate(ctx, conn); err != nil {
		return err
	}

	users := user.NewService(conn, user.Locale(cfg.Locale))
	if *resetOwner {
		owner, err := users.ResetSuperadminPassword(ctx, cfg.AdminPassword)
		if err != nil {
			return resetError(err, cfg.DataDir)
		}
		// Every device signed in with the old credential goes: a reset means
		// it is forgotten or compromised.
		sessions := auth.NewService(conn, users)
		// Before exit, and before ending sessions can fail: the password is
		// written, and the notice is the owner's only sign that it happened.
		sessions.SetMail(mail.NewService(conn, cfg.SMTP, cfg.PublicURL, logger), nil)
		sessions.PasswordChanged(ctx, owner, mail.OriginCommandLine, "")
		if err := sessions.DeleteUserSessionsExcept(ctx, owner.ID, ""); err != nil {
			return err
		}
		logger.Info("auth: owner password reset", "username", owner.Username)
		return nil
	}
	if err := users.EnsureSuperadmin(ctx, cfg.AdminUser, cfg.AdminPassword); err != nil {
		return err
	}
	imageDir := filepath.Join(cfg.DataDir, "images")
	if *demoMode {
		now := time.Now()
		if *demoNow != "" {
			if now, err = time.Parse(time.RFC3339, *demoNow); err != nil {
				return fmt.Errorf("-demo-now: %w", err)
			}
		}
		if err := seedDemo(ctx, conn, imageDir, cfg, demoDefaults, *demoOIDCIssuer, now, logger); err != nil {
			return err
		}
	}

	sessions := auth.NewService(conn, users)
	if err := sessions.DeleteExpired(ctx); err != nil {
		logger.Warn("auth: cleanup expired sessions failed", "err", err)
	}
	go sessions.SweepLoop(ctx, sweepInterval, logger)
	tokens := auth.NewTokenService(conn, users)
	images := image.NewService(conn, imageDir)
	avatars := avatar.NewService(conn, filepath.Join(cfg.DataDir, "avatars"), images)
	instance := settings.NewService(conn)
	mailer := mail.NewService(conn, cfg.SMTP, cfg.PublicURL, logger)
	oidcSettings := oidc.NewSettings(conn, oidc.Config{
		PublicURL: cfg.PublicURL, Issuer: cfg.OIDCIssuer, ClientID: cfg.OIDCClientID,
		ClientSecret: cfg.OIDCClientSecret, Name: cfg.OIDCName,
		CreateAccounts: cfg.OIDCCreateAccounts, AllowUnverifiedEmail: cfg.OIDCAllowUnverifiedEmail,
	})
	sessions.SetMail(mailer, oidcSettings.Provider)
	// Only log lines: both are resolved again on every request.
	if _, mailSource, err := mailer.Effective(ctx); err != nil {
		logger.Warn("mail: settings unreadable", "err", err)
	} else {
		logSource(logger, "mail", string(mailSource), string(mail.SourceNone))
	}
	if _, src, err := oidcSettings.Effective(ctx); err != nil {
		logger.Warn("oidc: settings unreadable", "err", err)
	} else {
		logSource(logger, "oidc", string(src), string(oidc.SourceNone))
	}
	previews, err := preview.NewService(ctx, conn, instance, images, logger)
	if err != nil {
		return err
	}
	shares := share.NewService(conn, instance, users)
	// Link previews, unsubscribe links and the accounts of a device share
	// the instance key; sign labels keep one's token from verifying as
	// another's.
	signingKey, err := instance.LinkPreviewKey(ctx)
	if err != nil {
		return err
	}
	pushes := push.NewService(conn, cfg.PublicURL, &http.Client{})
	pushDone := pushes.Start(ctx)
	notifications := notify.NewService(conn, signingKey, users, avatars, images, mailer, pushes, cfg.PublicURL)
	sessions.SetNotifier(notifications)
	recipes := recipe.NewService(conn, imageDir)
	recipes.SetCommentNotifier(notifications)
	recipes.SetTastyNotifier(notifications)
	imports := recipeimport.NewService(recipes, version, recipeimport.PublicOnly)
	aiClient := ai.NewClient()
	if cfg.AITrace {
		dir := filepath.Join(cfg.DataDir, "ai-traces")
		aiClient.TraceTo(dir, version)
		logger.Warn("rezepte: AI traces on, every AI request and its photos are kept", "dir", dir)
	}
	aiSettings := ai.NewSettings(sqlc.New(conn))
	// Scans run on ctx, never on a request's: a member may leave the page.
	scans := ai.NewJobs(ctx, ai.NewRun(aiClient, imports))
	// Finished scans outlive a restart; running ones do not.
	if err := scans.Persist(ctx, conn); err != nil {
		logger.Warn("ai: load kept scans failed", "err", err)
	}
	// Each model's scans at once, as the owner set them, read at every start.
	scans.SetLimits(aiSettings.Limits(ctx))
	// A saved model moves every member's room: their streams hear of it.
	aiSettings.OnChange(scans.Stir)
	// A scan its member has not taken 10 s after it ended pushes them.
	scans.OnDone(notifications.ScanFinished)
	// A deleted account's scans go from memory too, running ones canceled.
	users.OnDeleted(scans.DropUser)
	// One tick sweeps expired shares, finished scans and unclaimed comment
	// photos; the photos also at start. A failure is logged, never the end
	// of the loop.
	go func() {
		ticker := time.NewTicker(shareSweepInterval)
		defer ticker.Stop()
		for {
			if err := images.SweepCommentImages(ctx, time.Now()); err != nil {
				logger.Warn("image: sweep staged comment images failed", "err", err)
			}
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
			}
			if err := shares.Sweep(ctx, time.Now()); err != nil {
				logger.Warn("share: sweep expired shares failed", "err", err)
			}
			scans.Sweep(time.Now())
		}
	}()
	mailer.SetReporter(notifications)
	// Sends queue from here on; the command line above sends inside its call.
	mailer.Start(ctx)
	digestDone := notifications.StartRecipeDigest(ctx)
	updates := update.NewService(version, update.FeedURL, cfg.UpdateCheck && !*demoMode, &http.Client{Timeout: 10 * time.Second}, logger)
	updateDone := updates.Start(ctx)

	srv := httpserver.New(cfg, logger, web.Dist(), httpserver.Options{
		APIMiddleware:   auth.Middleware(sessions, tokens, cfg.SecureCookies),
		SecuritySchemes: auth.SecuritySchemes(),
		SpecGuard:       auth.RequireAuthOrLogin(sessions, tokens, cfg.SecureCookies),
		// A public share's page first: /s/{token} is never a recipe page.
		LinkPreview:  httpserver.PreviewFuncs(shares.ForRequest, previews.ForRequest),
		ShellHeaders: share.ShellHeaders,
		Version:      version,
	})
	device := auth.NewDevice(signingKey)
	auth.Register(srv.API(), sessions, device, cfg.SecureCookies)
	auth.RegisterDevice(srv.API(), sessions, device, cfg.SecureCookies)
	oidc.Register(srv.API(), oidc.New(oidcSettings, sessions, users, device, cfg.SecureCookies))
	recipe.Register(srv.API(), recipes)
	shoppingSvc := shopping.NewService(conn)
	shoppingSvc.SetInviteNotifier(notifications)
	srv.OnShutdown(shoppingSvc.Hub().Close)
	srv.OnShutdown(scans.Close)
	shopping.Register(srv.API(), shoppingSvc)
	planSvc := mealplan.NewService(conn, shoppingSvc)
	planSvc.SetInviteNotifier(notifications)
	srv.OnShutdown(planSvc.Hub().Close)
	mealplan.Register(srv.API(), planSvc)
	mealplan.RegisterFeed(srv.API(), mealplan.NewFeeds(conn, cfg.PublicURL))
	recipeimport.Register(srv.API(), imports)
	uploadLinks := image.NewUploadLinks(cfg.PublicURL, users)
	photos := mcpserver.Photos{Images: images, Links: uploadLinks, Fetch: recipeimport.NewFetcher(version, recipeimport.PublicOnly)}
	if err := mcpserver.Register(srv.API(), recipes, shoppingSvc, planSvc, version, photos); err != nil {
		return fmt.Errorf("mcp: %w", err)
	}
	image.Register(srv.API(), images)
	image.RegisterUploadLink(srv.API(), images, uploadLinks)
	avatar.Register(srv.API(), avatars)
	// Leftovers of a killed process are only wasted disk, so a failed sweep
	// is worth a warning, not a refusal to start.
	if err := transfer.SweepTemp(cfg.DataDir); err != nil {
		logger.Warn("transfer: remove temp files failed", "err", err)
	}
	if err := pdf.SweepTemp(cfg.DataDir); err != nil {
		logger.Warn("pdf: remove work dirs failed", "err", err)
	}
	if err := typstbin.SweepStale(os.TempDir()); err != nil {
		logger.Warn("pdf: remove stale typst dirs failed", "err", err)
	}
	transfer.Register(srv.API(), transfer.NewService(recipes, images, cfg.DataDir, transfer.InputValidator(srv.API())))
	// The probe needs typst; without one PDFs are off and the custom
	// templates stay unchecked, a different log line than a broken template.
	templateDir := cfg.PDFTemplateDir
	pdfAvailable := pdf.Available()
	if !pdfAvailable {
		logger.Warn("pdf: typst unavailable, PDF downloads are off")
		templateDir = ""
	}
	renderer := pdf.NewRenderer(cfg.DataDir, max(1, runtime.NumCPU()/2))
	runnable := pdf.LoadTemplates(ctx, renderer, templateDir, logger)
	pdfs := pdf.NewService(renderer, recipes, images, instance, cfg.PublicURL, version, pdfAvailable && runnable, logger)
	pdf.Register(srv.API(), pdfs)
	settings.Register(srv.API(), instance, mailer.Enabled, pdfs.Info, func(ctx context.Context) ai.AIAvailability {
		s, err := aiSettings.Get(ctx)
		if err != nil {
			logger.Warn("ai: read settings failed", "err", err)
		}
		return s.Available()
	})
	update.Register(srv.API(), updates)
	mailapi.Register(srv.API(), mailer, users)
	oidc.RegisterSettings(srv.API(), oidcSettings)
	ai.RegisterSettings(srv.API(), aiSettings, aiClient)
	ai.RegisterTest(srv.API(), aiSettings, aiClient)
	ai.RegisterInstructions(srv.API())
	ai.RegisterScans(srv.API(), scans, aiSettings, images)
	ai.RegisterRefine(srv.API(), scans, aiSettings, images)
	ai.RegisterListWrites(srv.API(), scans, aiSettings, aiClient, shoppingSvc)
	preview.Register(srv.API(), previews)
	share.Register(srv.API(), shares)
	share.RegisterPublic(srv.API(), shares, recipes, images, avatars)
	notify.Register(srv.API(), notifications)
	push.Register(srv.API(), pushes)
	userapi.Register(srv.API(), users, sessions, avatars,
		func(ctx context.Context) string { return oidcSettings.Provider(ctx).Issuer }, mailer, userapi.NewCounts(recipes, shoppingSvc, planSvc))
	tokenapi.Register(srv.API(), tokens)
	// The deadline counts from the stop signal, so the server's own wait
	// for open requests is part of it rather than added to it.
	stopped := make(chan time.Time, 1)
	context.AfterFunc(ctx, func() { stopped <- time.Now() })
	err = srv.Run(ctx, serverWait)
	stop() // a failed listen returns before ctx ends
	// One deadline for all of them, in this order: the digest and a
	// forgotten password hand their mails to the queue before the queue
	// drains. The update check needs none: ctx is canceled, which ends its
	// request.
	deadline := (<-stopped).Add(shutdownWait)
	select {
	case <-digestDone:
	case <-time.After(time.Until(deadline)):
		logger.Warn("rezepte: recipe digest still running at exit, its remaining mails are lost")
	}
	resetsDone := make(chan struct{})
	go func() { sessions.Wait(); close(resetsDone) }()
	select {
	case <-resetsDone:
	case <-time.After(time.Until(deadline)):
		logger.Warn("rezepte: a password reset mail was still being prepared at exit")
	}
	mailer.Stop(time.Until(deadline))
	<-updateDone
	select {
	case <-pushDone:
	case <-time.After(time.Until(deadline)):
		logger.Warn("rezepte: push still sending at exit")
	}
	return err
}

// useDemoDefaults reports whether the well-known demo credentials stand in
// for the operator's configuration. Demo mode must work with no configuration
// at all, so they do whenever --demo is passed and no password is set - except
// during a reset, which would write the password published in the user docs
// onto the instance owner's account. A reset without REZEPTE_ADMIN_PASSWORD is
// refused with user.ErrAdminPasswordRequired instead, --demo or not.
func useDemoDefaults(demoMode, resetOwner bool, adminPassword string) bool {
	return demoMode && !resetOwner && adminPassword == ""
}

// resetErr carries an operator-facing message for the reset path while
// keeping the service's sentinel reachable. fmt.Errorf with %w would append
// the sentinel's own wording, which is written for the startup caller and
// tells someone who mistyped REZEPTE_DATA_DIR to recreate a database they
// have not lost.
type resetErr struct {
	msg string
	err error
}

func (e resetErr) Error() string { return e.msg }
func (e resetErr) Unwrap() error { return e.err }

// resetError restates the two sentinel errors the reset can return in the
// operator's terms. The service wording is written for the start path, where
// an owner-less database is a broken instance and a missing password is a
// first start; neither is true here. A mistyped REZEPTE_DATA_DIR is the
// likeliest reason the reset finds no owner, so the message names the
// directory it looked in rather than telling anyone to recreate a database.
// Anything else passes through untouched.
func resetError(err error, dataDir string) error {
	switch {
	case errors.Is(err, user.ErrNoSuperadmin):
		return resetErr{
			msg: fmt.Sprintf("no Rezepte instance with an owner at %s: check REZEPTE_DATA_DIR", dataDir),
			err: err,
		}
	case errors.Is(err, user.ErrAdminPasswordRequired):
		return resetErr{
			msg: "REZEPTE_ADMIN_PASSWORD is required to reset the owner's password",
			err: err,
		}
	}
	return err
}

// seedDemo fills an empty instance with the sample recipes - and, on the
// demo credentials, with the demo's other members, the samples they wrote
// and their tasty marks - and prints the logins so operators know how to
// log in. demoDefaults
// tells whether cfg.AdminUser/AdminPassword were replaced with the
// well-known demo credentials, or came from the operator's configuration.
// oidcIssuer is the issuer jonas's identity is linked at, empty for none.
// now is what the sample comments are dated back from.
func seedDemo(ctx context.Context, conn *sql.DB, imageDir string, cfg config.Config, demoDefaults bool, oidcIssuer string, now time.Time, logger *slog.Logger) error {
	locale := user.Locale(cfg.Locale)
	password := "from REZEPTE_ADMIN_PASSWORD" //nolint:gosec // G101: log label, not a credential
	var members []user.User
	if demoDefaults {
		password = demo.AdminPassword
		// The members' passwords are as public as the admin's, so they come
		// only with the published credentials, never beside an operator's own.
		// They exist before the seed, which writes some samples as theirs.
		var err error
		if members, err = demo.AddMembers(ctx, conn, locale, logger); err != nil {
			return err
		}
	}
	sum, err := demo.Seed(ctx, conn, imageDir, cfg.AdminUser, members, locale, now, logger)
	if err != nil {
		return err
	}
	if demoDefaults {
		if err := demo.SeedMembers(ctx, conn, sum, cfg.AdminUser, oidcIssuer); err != nil {
			return err
		}
		avatars := avatar.NewService(conn, filepath.Join(cfg.DataDir, "avatars"), image.NewService(conn, imageDir))
		if err := demo.SeedAvatars(ctx, conn, avatars, logger); err != nil {
			return err
		}
	}
	rows := [][3]string{{cfg.AdminUser, password, "admin"}}
	if demoDefaults {
		// From the list, not from members: on a kept data directory the
		// members exist already and AddMembers creates none.
		for _, name := range demo.Members {
			rows = append(rows, [3]string{name, demo.MemberPassword(name), "member"})
		}
	}
	// A table straight to stdout, past the log level, which `mise run demo`
	// sets to warn: the logins are what someone starting a demo is after. A
	// log collector reading JSON gets a record instead.
	if cfg.LogFormat == "text" {
		writeDemoTable(os.Stdout, cfg.OpenURL(), rows)
		return nil
	}
	logger.Info("demo: ready", "url", cfg.OpenURL(), "logins", rows, "seeded", !sum.Skipped)
	return nil
}

// writeDemoTable prints where the demo runs and its logins: user, password,
// role per row.
func writeDemoTable(w io.Writer, url string, rows [][3]string) {
	rule := strings.Repeat("─", 30)
	_, _ = fmt.Fprintf(w, "demo ready at %s\n%s\n", url, rule)
	tw := tabwriter.NewWriter(w, 0, 0, 2, ' ', 0)
	_, _ = fmt.Fprintln(tw, "user\tpassword\trole")
	for _, r := range rows {
		_, _ = fmt.Fprintf(tw, "%s\t%s\t%s\n", r[0], r[1], r[2])
	}
	_ = tw.Flush()
	_, _ = fmt.Fprintln(w, rule)
}

// logSource says where the mail or sign-in provider settings come from, at
// start: from the environment, the settings, or none.
func logSource(logger *slog.Logger, area, source, none string) {
	if source == none {
		logger.Info(area + ": not configured")
		return
	}
	logger.Info(area+": configured", "source", source)
}

func newLogger(cfg config.Config) *slog.Logger {
	opts := &slog.HandlerOptions{Level: cfg.LogLevel}
	if cfg.LogFormat == "json" {
		return slog.New(slog.NewJSONHandler(os.Stdout, opts))
	}
	stat, err := os.Stdout.Stat()
	terminal := err == nil && stat.Mode()&os.ModeCharDevice != 0
	return slog.New(newTextHandler(os.Stdout, cfg.LogLevel, useColor(terminal, os.Getenv)))
}
