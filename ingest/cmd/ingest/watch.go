package main

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"sync"
	"sync/atomic"
	"time"

	"signaldesk/ingest/internal/edgar"
	"signaldesk/ingest/internal/store"
)

// watcher follows the SEC's feed of new 8-Ks and stores each followed company's earnings release.
//
// Nothing is lost when it dies: filings are saved to the queue before the "poll" mark moves, and a
// claimed filing comes back when its lease ends. The feed only holds the newest few hundred 8-Ks, so
// when it no longer reaches back to the last poll, a sweep asks the SEC for each company's own list.
type watcher struct {
	client  *edgar.Client
	st      *store.Store
	dataDir string
	follow  map[string]string // CIK -> ticker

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
	return &watcher{client: c, st: st, dataDir: dataDir, follow: follow, every: 10 * time.Second,
		overlap: 15 * time.Minute, lease: 2 * time.Minute, retry: 30 * time.Second, workers: 3, started: time.Now()}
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
	loop(w.every, func(ctx context.Context) (bool, error) { return false, w.poll(ctx) }, "poll")
	loop(6*w.every, func(ctx context.Context) (bool, error) { return false, w.dailySweep(ctx) }, "sweep")
	for range w.workers {
		loop(w.every/10, w.work, "queue")
	}
	wg.Wait()
}

// catchUp looks once and stores everything new. It fails if any filing could not be stored: the caller
// (the public site's hourly job) then keeps its old mark, so the next run looks for that filing again.
func (w *watcher) catchUp(ctx context.Context) error {
	if err := w.poll(ctx); err != nil {
		return err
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
	return errors.New("some filings could not be stored")
}

// poll saves what is new in the feed, reading back until it overlaps the last successful poll.
func (w *watcher) poll(ctx context.Context) error {
	now := time.Now().Round(0) // wall clock: the monotonic one stops while a laptop sleeps
	last, err := w.st.State(ctx, "poll")
	if err != nil {
		return err
	}
	if last.IsZero() {
		last = now.Add(-firstLookback)
	}
	reached, queued := false, 0
	var unreadable error
	for page := 0; page < maxFeedPages && !reached; page++ {
		body, err := w.client.Get(ctx, edgar.FeedURL(page*edgar.FeedPageSize))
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
			_, followed := w.follow[e.CIK]
			rows = append(rows, store.Seen{
				AccessionNo: e.AccessionNumber, CIK: e.CIK, Company: e.Company, Items: e.Items,
				FiledDate: e.FilingDate, AcceptedAt: *e.AcceptanceDateTime,
				Live:   e.AcceptanceDateTime.After(w.started) && now.Sub(last) < 3*time.Minute,
				Wanted: followed && e.Form == "8-K" && e.HasItem(earningsItem),
			})
			reached = reached || e.AcceptanceDateTime.Before(last.Add(-w.overlap))
		}
		n, err := w.st.SaveSeen(ctx, "feed", rows)
		if err != nil {
			return err
		}
		queued += n
	}
	if queued > 0 {
		slog.Info("new earnings releases", "n", queued)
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
	return w.st.SetState(ctx, "poll", now)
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

// sweep queues every followed company's earnings release filed since then that we do not have yet.
func (w *watcher) sweep(ctx context.Context, since time.Time) error {
	began := time.Now().Round(0)
	// A filing accepted in the evening carries the next business day's date, never an earlier one.
	day := since.UTC().Truncate(24 * time.Hour).Add(-24 * time.Hour)
	sel := edgar.Selection{PerForm: map[string]int{"8-K": 0}, Since: day, Require8KItem: earningsItem}
	var queued, failed atomic.Int64
	var wg sync.WaitGroup
	ciks := make(chan string)
	for range sweepWorkers { // the client still holds all of them to the SEC's rate limit
		wg.Add(1)
		go func() {
			defer wg.Done()
			for cik := range ciks {
				n, err := w.sweepCompany(ctx, cik, sel)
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
		rows = append(rows, store.Seen{AccessionNo: f.AccessionNumber, CIK: cik, Company: sub.Name,
			Items: f.Items, FiledDate: f.FilingDate, AcceptedAt: *f.AcceptanceDateTime, Wanted: true})
	}
	return w.st.SaveSeen(ctx, "sweep", rows)
}

// work stores one queued filing's press release. It reports true when there may be more to do.
func (w *watcher) work(ctx context.Context) (bool, error) {
	j, err := w.st.Claim(ctx, w.lease)
	if err != nil || j == nil {
		return false, err
	}
	// Stop well before the lease ends, so no one else picks the filing up while we hold it.
	jobCtx, cancel := context.WithTimeout(ctx, w.lease*3/4)
	defer cancel()
	err = w.storeRelease(jobCtx, j)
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
	slog.Info("stored", "ticker", w.follow[j.CIK], "accession", j.AccessionNo)
	return true, w.st.Finish(ctx, j.AccessionNo)
}

func (w *watcher) storeRelease(ctx context.Context, j *store.Job) error {
	id, err := w.st.UpsertCompany(ctx, j.CIK, w.follow[j.CIK], j.Company)
	if err != nil {
		return err
	}
	_, err = ingestFiling(ctx, w.client, w.st, w.dataDir, id, edgar.Filing{CIK: j.CIK,
		AccessionNumber: j.AccessionNo, Form: "8-K", Items: j.Items, FilingDate: j.FiledDate}, true)
	return err
}
