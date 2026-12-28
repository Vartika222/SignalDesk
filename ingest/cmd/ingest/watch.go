package main

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"signaldesk/ingest/internal/edgar"
	"signaldesk/ingest/internal/store"
)

// watcher follows the SEC's feeds of new 8-Ks, Form 4s and 6-Ks. For the companies it follows it stores each
// earnings release, the opening sentences of every other announcement, and the insider trades.
//
// Nothing is lost when it dies: filings are saved to the queue before the poll's mark moves, and a
// claimed filing comes back when its lease ends. The feed only holds the newest few hundred 8-Ks, so
// when it no longer reaches back to the last poll, a sweep asks the SEC for each company's own list.
type watcher struct {
	client  *edgar.Client
	st      *store.Store
	dataDir string
	follow  map[string]string // CIK -> ticker
	foreign map[string]string // the same for companies abroad, which announce on Form 6-K

	every   time.Duration // between polls
	overlap time.Duration // how far behind the last poll to look again, for filings the feed shows late
	lease   time.Duration // longer than a job may take
	retry   time.Duration // wait after a first failure, doubling each time
	workers int
	started time.Time
}

const (
	earningsItem  = "2.02"
	maxAttempts   = 8
	maxFeedPages  = 10
	sweepWorkers  = 6
	firstLookback = 7 * 24 * time.Hour
)

func newWatcher(c *edgar.Client, st *store.Store, dataDir string, follow map[string]string) *watcher {
	return &watcher{client: c, st: st, dataDir: dataDir, follow: follow, foreign: map[string]string{}, every: 10 * time.Second,
		overlap: 15 * time.Minute, lease: 2 * time.Minute, retry: 30 * time.Second, workers: 8, started: time.Now()}
}

// run polls, sweeps and works the queue until ctx ends.
func (w *watcher) run(ctx context.Context) {
	var wg sync.WaitGroup
	loop := func(wait time.Duration, step func(context.Context) (again bool, err error), name string) {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for ctx.Err() == nil {
				pause := wait
				again, err := step(ctx)
				if err != nil && ctx.Err() == nil {
					slog.Error(name, "err", err)
					pause = max(wait, min(time.Minute, 6*w.every)) // go easy on whatever is failing
				} else if again {
					continue
				}
				select {
				case <-ctx.Done():
				case <-time.After(pause):
				}
			}
		}()
	}
	slog.Info("watching", "companies", len(w.follow), "every", w.every)
	loop(w.every, func(ctx context.Context) (bool, error) { return false, w.poll(ctx, announcements) }, "poll")
	loop(6*w.every, func(ctx context.Context) (bool, error) { return false, w.poll(ctx, insiders) }, "insiders")
	if len(w.foreign) > 0 {
		loop(6*w.every, func(ctx context.Context) (bool, error) { return false, w.poll(ctx, abroad) }, "abroad")
	}
	loop(6*w.every, func(ctx context.Context) (bool, error) { return false, w.dailySweep(ctx) }, "sweep")
	for range w.workers {
		loop(w.every/10, w.work, "queue")
	}
	wg.Wait()
}

// catchUp looks once and stores everything new, trying again what fails. One filing that can't be stored doesn't
// stop the caller, the public site's hourly job: tape.py then moves its mark back, so the next run tries it again.
func (w *watcher) catchUp(ctx context.Context) error {
	feeds := []feed{announcements, insiders}
	if len(w.foreign) > 0 {
		feeds = append(feeds, abroad)
	}
	for _, f := range feeds {
		if err := w.poll(ctx, f); err != nil {
			return err
		}
	}
	for range 5 {
		for {
			again, err := w.work(ctx)
			if err != nil {
				return err
			}
			if !again {
				break
			}
		}
		left, err := w.st.Unfinished(ctx)
		if err != nil || left == 0 {
			return err
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(w.retry):
		}
	}
	slog.Warn("some filings could not be stored; the next run tries them again")
	return nil
}

// feed is one of the SEC's lists of new filings, and the name its progress is saved under.
type feed struct{ form, mark string }

var announcements, insiders, abroad = feed{"8-K", "poll"}, feed{"4", "insiders"}, feed{"6-K", "abroad"}

// poll saves what is new in the feed, reading back until it overlaps the last successful poll.
func (w *watcher) poll(ctx context.Context, f feed) error {
	now := time.Now().Round(0) // wall clock: the monotonic one stops while a laptop sleeps
	last, err := w.st.State(ctx, f.mark)
	if err != nil {
		return err
	}
	if last.IsZero() {
		last = now.Add(-firstLookback)
	}
	reached, queued := false, 0
	var unreadable error
	for page := 0; page < maxFeedPages && !reached; page++ {
		body, err := w.client.Get(ctx, edgar.FeedURL(f.form, page*edgar.FeedPageSize))
		if err != nil {
			return err
		}
		entries, err := edgar.ParseFeed(body)
		unreadable = errors.Join(unreadable, err)
		if len(entries) == 0 {
			if page == 0 {
				return errors.Join(errors.New("the feed came back empty"), err)
			}
			break
		}
		var rows []store.Seen
		for _, e := range entries {
			reached = reached || e.AcceptanceDateTime.Before(last.Add(-w.overlap))
			_, followed := w.follow[e.CIK]
			if f == abroad {
				_, followed = w.foreign[e.CIK]
			}
			if f != announcements && !(followed && e.Form == f.form) {
				continue // thousands a day; unfollowed 8-Ks are kept because they measure our delay
			}
			rows = append(rows, store.Seen{
				AccessionNo: e.AccessionNumber, Form: e.Form, CIK: e.CIK, Company: e.Company, Items: e.Items,
				FiledDate: e.FilingDate, AcceptedAt: *e.AcceptanceDateTime,
				Live:   e.AcceptanceDateTime.After(w.started) && now.Sub(last) < 3*time.Minute,
				Wanted: followed && e.Form == f.form,
			})
		}
		n, err := w.st.SaveSeen(ctx, "feed", rows)
		if err != nil {
			return err
		}
		queued += n
	}
	if queued > 0 {
		slog.Info("new filings to read", "form", f.form, "n", queued)
	}
	if unreadable != nil {
		slog.Warn("feed entries skipped; the daily sweep will catch any that matter", "err", unreadable)
	}
	if !reached {
		slog.Info("the feed does not reach the last poll; sweeping", "last", last)
		if err := w.sweep(ctx, last.Add(-w.overlap)); err != nil {
			return err
		}
	}
	return w.st.SetState(ctx, f.mark, now)
}

// dailySweep double-checks the feed once a day against each company's own filing list.
func (w *watcher) dailySweep(ctx context.Context) error {
	now := time.Now().Round(0)
	polled, err := w.st.State(ctx, "poll")
	if err != nil || now.Sub(polled) > 3*time.Minute {
		return err // the poller is behind and may be sweeping already
	}
	last, err := w.st.State(ctx, "sweep")
	if err != nil || now.Sub(last) < 20*time.Hour {
		return err
	}
	if last.IsZero() {
		last = now.Add(-firstLookback)
	}
	return w.sweep(ctx, last.Add(-24*time.Hour))
}

// sweep saves every followed company's 8-Ks and Form 4s, or 6-Ks, filed since then that we do not have yet.
func (w *watcher) sweep(ctx context.Context, since time.Time) error {
	began := time.Now().Round(0)
	// A filing accepted in the evening carries the next business day's date, never an earlier one.
	day := since.UTC().Truncate(24 * time.Hour).Add(-24 * time.Hour)
	sel := edgar.Selection{PerForm: map[string]int{"8-K": 0, "4": 0}, Since: day}
	selAbroad := edgar.Selection{PerForm: map[string]int{"6-K": 0}, Since: day}
	var queued, failed atomic.Int64
	var wg sync.WaitGroup
	ciks := make(chan string)
	for range sweepWorkers { // the client still holds all of them to the SEC's rate limit
		wg.Add(1)
		go func() {
			defer wg.Done()
			for cik := range ciks {
				which := sel
				if w.foreign[cik] != "" {
					which = selAbroad
				}
				n, err := w.sweepCompany(ctx, cik, which)
				queued.Add(int64(n))
				if err != nil && ctx.Err() == nil {
					slog.Error("sweep", "cik", cik, "err", err)
					failed.Add(1)
				}
			}
		}()
	}
	for cik := range w.follow {
		ciks <- cik
	}
	for cik := range w.foreign {
		ciks <- cik
	}
	close(ciks)
	wg.Wait()
	if ctx.Err() != nil {
		return ctx.Err()
	}
	slog.Info("sweep done", "companies", len(w.follow), "queued", queued.Load(), "failed", failed.Load(),
		"took", time.Since(began).Round(time.Second))
	if n := failed.Load(); n > 0 {
		return fmt.Errorf("sweep: %d companies could not be checked", n)
	}
	return w.st.SetState(ctx, "sweep", began)
}

func (w *watcher) sweepCompany(ctx context.Context, cik string, sel edgar.Selection) (int, error) {
	body, err := w.client.Get(ctx, "https://data.sec.gov/submissions/CIK"+cik+".json")
	var status *edgar.StatusError
	if errors.As(err, &status) && status.Status == http.StatusNotFound {
		slog.Warn("sweep: the SEC has no filing list", "cik", cik)
		return 0, nil
	}
	if err != nil {
		return 0, err
	}
	sub, err := edgar.ParseSubmissions(body)
	if err != nil {
		return 0, err
	}
	var rows []store.Seen
	for _, f := range sel.Select(sub.Recent) {
		if f.AcceptanceDateTime == nil {
			f.AcceptanceDateTime = &f.FilingDate
		}
		rows = append(rows, store.Seen{AccessionNo: f.AccessionNumber, Form: f.Form, CIK: cik, Company: sub.Name,
			Items: f.Items, FiledDate: f.FilingDate, AcceptedAt: *f.AcceptanceDateTime, Wanted: true})
	}
	return w.st.SaveSeen(ctx, "sweep", rows)
}

// work stores what we want from one queued filing. It reports true when there may be more to do.
func (w *watcher) work(ctx context.Context) (bool, error) {
	j, err := w.st.Claim(ctx, w.lease)
	if err != nil || j == nil {
		return false, err
	}
	// Stop well before the lease ends, so no one else picks the filing up while we hold it.
	jobCtx, cancel := context.WithTimeout(ctx, w.lease*3/4)
	defer cancel()
	switch f := (edgar.Filing{CIK: j.CIK, AccessionNumber: j.AccessionNo, Form: j.Form, Items: j.Items, FilingDate: j.FiledDate}); {
	case f.Form == "6-K":
		err = w.storeForeign(jobCtx, j.Company, f)
	case f.Form == "4":
		err = w.storeTrades(jobCtx, f)
	case f.HasItem(earningsItem):
		err = w.storeRelease(jobCtx, j.Company, f)
	default:
		err = w.storeExcerpt(jobCtx, f)
	}
	if ctx.Err() != nil {
		return false, nil // shutting down; the lease brings it back
	}
	if err != nil {
		final := j.Attempts >= maxAttempts
		slog.Error("filing", "accession", j.AccessionNo, "company", j.Company, "attempt", j.Attempts,
			"gave_up", final, "err", err)
		wait := min(w.retry<<(j.Attempts-1), 30*time.Minute)
		return true, w.st.Retry(ctx, j.AccessionNo, err, wait, final)
	}
	slog.Info("stored", "ticker", w.follow[j.CIK]+w.foreign[j.CIK], "form", j.Form, "accession", j.AccessionNo)
	return true, w.st.Finish(ctx, j.AccessionNo)
}

func (w *watcher) storeRelease(ctx context.Context, company string, f edgar.Filing) error {
	id, err := w.st.UpsertCompany(ctx, f.CIK, w.follow[f.CIK], company)
	if err != nil {
		return err
	}
	_, err = ingestFiling(ctx, w.client, w.st, w.dataDir, id, f, true)
	return err
}

func (w *watcher) storeExcerpt(ctx context.Context, f edgar.Filing) error {
	body, err := w.client.Get(ctx, f.IndexURL())
	if err != nil {
		return err
	}
	index, err := edgar.ParseIndex(body)
	if err != nil {
		return err
	}
	doc, ok := index.FindExhibit("8-K", "8-K")
	if !ok {
		return errors.New("no 8-K in the filing")
	}
	if body, err = w.client.Get(ctx, f.DocURL(doc.Name)); err != nil {
		return err
	}
	return w.st.SaveExcerpt(ctx, f.AccessionNumber, edgar.Excerpt(body, f.Items))
}

// storeForeign keeps how a 6-K tells its news: in the letter attached to it, or else in the form itself.
func (w *watcher) storeForeign(ctx context.Context, company string, f edgar.Filing) error {
	if _, err := w.st.UpsertCompany(ctx, f.CIK, w.foreign[f.CIK], company); err != nil {
		return err
	}
	body, err := w.client.Get(ctx, f.IndexURL())
	if err != nil {
		return err
	}
	index, err := edgar.ParseIndex(body)
	if err != nil {
		return err
	}
	text := ""
	for _, kind := range []string{"EX-99.1", "6-K"} {
		doc, ok := index.FindExhibit(kind, kind[:min(len(kind), 5)])
		if !ok || text != "" || strings.HasSuffix(doc.Name, ".pdf") {
			continue
		}
		if body, err = w.client.Get(ctx, f.DocURL(doc.Name)); err != nil {
			return err
		}
		text = edgar.LetterExcerpt(body)
	}
	return w.st.SaveExcerpt(ctx, f.AccessionNumber, text)
}

func (w *watcher) storeTrades(ctx context.Context, f edgar.Filing) error {
	body, err := w.client.Get(ctx, f.SubmissionURL())
	if err != nil {
		return err
	}
	cik, trades, err := edgar.ParseForm4(body)
	if err != nil {
		return err
	}
	if _, followed := w.follow[cik]; !followed {
		return nil // a followed company trading another company's shares
	}
	return w.st.SaveTrades(ctx, f.AccessionNumber, cik, trades)
}
