package feeds

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"cookbook/internal/scrape"
)

func recipePage(name string) string {
	return fmt.Sprintf(`<html lang="en"><script type="application/ld+json">
{"@type":"Recipe","name":%q,"recipeIngredient":["2 eggs"],"recipeInstructions":["Boil the eggs for 8 minutes."]}
</script></html>`, name)
}

// A fake site: a feed listing a recipe, an article (no recipe data), a page
// robots.txt forbids, another recipe, and one already in the book.
func fakeSite(t *testing.T) *httptest.Server {
	var srv *httptest.Server
	srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/robots.txt":
			fmt.Fprint(w, "User-agent: *\nDisallow: /private/\n")
		case "/feed":
			fmt.Fprint(w, "<rss><channel><link>"+srv.URL+"</link>")
			for _, p := range []string{"/r/soup", "/news", "/private/r", "/r/cake", "/r/known"} {
				fmt.Fprintf(w, "<item><title>x</title><link>%s%s</link></item>", srv.URL, p)
			}
			fmt.Fprint(w, "</channel></rss>")
		case "/news":
			fmt.Fprint(w, "<html><p>ten tips</p></html>")
		case "/private/r":
			t.Error("robots.txt was ignored")
		default:
			if strings.HasPrefix(r.URL.Path, "/r/") {
				fmt.Fprint(w, recipePage(strings.TrimPrefix(r.URL.Path, "/r/")))
				return
			}
			http.NotFound(w, r)
		}
	}))
	return srv
}

func TestRunImportsOnlyNewRecipes(t *testing.T) {
	site := fakeSite(t)
	defer site.Close()
	f := scrape.NewFetcher()
	f.MinDelay = 0

	var saved []string
	save := func(_ context.Context, d *scrape.Draft, _ string) (string, error) {
		saved = append(saved, d.Recipe.Title["en"])
		return "id-" + d.Recipe.Title["en"], nil
	}
	known := func(u string) (string, bool) { return "existing", strings.HasSuffix(u, "/r/known") }

	cfg := Config{Enabled: true, IntervalHours: 24, PerSource: 5,
		Sources: []Source{{Name: "fake", Lang: "en", Kind: "rss", Enabled: true, URL: site.URL + "/feed"}}}
	dir := t.TempDir()
	r := NewRunner(dir, cfg, f, save, known)
	if err := r.Run(context.Background()); err != nil {
		t.Fatal(err)
	}
	if strings.Join(saved, ",") != "soup,cake" {
		t.Fatalf("saved %v", saved)
	}
	st := r.Status()
	if st.Sources["fake"].Imported != 2 {
		t.Errorf("status %+v", st.Sources)
	}
	if res := st.Recent; len(res) != 5 {
		t.Errorf("recent %+v", res)
	}

	// A second run, from a fresh process reading feeds.json, imports nothing:
	// imported, skipped, disallowed and known links are all remembered.
	saved = nil
	r2 := NewRunner(dir, cfg, f, save, known)
	if err := r2.Run(context.Background()); err != nil {
		t.Fatal(err)
	}
	if len(saved) != 0 {
		t.Errorf("re-imported %v", saved)
	}
}

func TestPerSourceLimit(t *testing.T) {
	site := fakeSite(t)
	defer site.Close()
	f := scrape.NewFetcher()
	f.MinDelay = 0
	n := 0
	save := func(context.Context, *scrape.Draft, string) (string, error) { n++; return fmt.Sprint(n), nil }
	cfg := Config{Enabled: true, IntervalHours: 24, PerSource: 1,
		Sources: []Source{{Name: "fake", Kind: "rss", Enabled: true, URL: site.URL + "/feed"}}}
	r := NewRunner(t.TempDir(), cfg, f, save, func(string) (string, bool) { return "", false })
	r.Run(context.Background())
	if n != 1 {
		t.Errorf("imported %d, want 1 (per_source)", n)
	}
}

func TestVariants(t *testing.T) {
	for in, want := range map[string]string{
		"https://www.bbcgoodfood.com/us/recipes/x": "https://www.bbcgoodfood.com/us/recipes/x https://www.bbcgoodfood.com/recipes/x",
		"https://www.bbcgoodfood.com/recipes/x":    "https://www.bbcgoodfood.com/recipes/x https://www.bbcgoodfood.com/us/recipes/x",
		"https://www.nosalty.hu/recept/x":          "https://www.nosalty.hu/recept/x",
	} {
		if got := strings.Join(Variants(in), " "); got != want {
			t.Errorf("Variants(%s) = %s", in, got)
		}
	}
}

// A site that lists each recipe twice (BBC Good Food's /us/ edition) gets one
// copy, whichever address comes first, in the same run or a later one.
func TestRegionalTwinsAreOneRecipe(t *testing.T) {
	var srv *httptest.Server
	var feed []string
	srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.URL.Path == "/feed":
			fmt.Fprint(w, "<rss><channel>")
			for _, p := range feed {
				fmt.Fprintf(w, "<item><title>x</title><link>%s%s</link></item>", srv.URL, p)
			}
			fmt.Fprint(w, "</channel></rss>")
		case strings.Contains(r.URL.Path, "/r/"):
			fmt.Fprint(w, recipePage(r.URL.Path[strings.LastIndex(r.URL.Path, "/")+1:]))
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()
	host := strings.TrimPrefix(srv.URL, "http://")
	host = host[:strings.LastIndex(host, ":")]
	regional[host] = "/us"
	defer delete(regional, host)

	f := scrape.NewFetcher()
	f.MinDelay = 0
	var saved []string
	save := func(_ context.Context, d *scrape.Draft, _ string) (string, error) {
		saved = append(saved, d.Recipe.Title["en"])
		return d.Recipe.Title["en"], nil
	}
	none := func(string) (string, bool) { return "", false }
	cfg := Config{Enabled: true, IntervalHours: 24, PerSource: 5,
		Sources: []Source{{Name: "fake", Lang: "en", Kind: "rss", Enabled: true, URL: srv.URL + "/feed"}}}
	dir := t.TempDir()

	feed = []string{"/us/r/soup", "/r/soup"}
	if err := NewRunner(dir, cfg, f, save, none).Run(context.Background()); err != nil {
		t.Fatal(err)
	}
	feed = []string{"/r/soup", "/us/r/cake"}
	if err := NewRunner(dir, cfg, f, save, none).Run(context.Background()); err != nil {
		t.Fatal(err)
	}
	if strings.Join(saved, ",") != "soup,cake" {
		t.Errorf("saved %v, want soup,cake", saved)
	}
}

func TestParseConfig(t *testing.T) {
	c, err := ParseConfig([]byte(`{"per_source": 5}`))
	if err != nil || c.PerSource != 5 || len(c.Sources) != len(Defaults().Sources) || !c.Enabled {
		t.Errorf("partial config should keep defaults: %+v %v", c, err)
	}
	if _, err := ParseConfig([]byte(`{"sources":[{"name":"x","kind":"rss","include":"("}]}`)); err == nil {
		t.Error("bad regexp accepted")
	}
}

func TestScheduleIsDue(t *testing.T) {
	cfg := Config{Enabled: true, IntervalHours: 24}
	r := NewRunner(t.TempDir(), cfg, scrape.NewFetcher(), nil, nil)
	now := time.Now()
	if !r.due(now) {
		t.Error("a fresh install (never run) is not due")
	}
	r.st.LastRun = now
	if r.due(now.Add(time.Hour)) {
		t.Error("due an hour after the last run")
	}
	if !r.due(now.Add(24 * time.Hour)) {
		t.Error("not due after the interval")
	}
	r.cfg.Enabled = false
	if r.due(now.Add(48 * time.Hour)) {
		t.Error("due while disabled")
	}
}

// The loop must start the first run on its own on a fresh install, without
// anyone pressing Run now.
func TestLoopRunsOnAFreshInstall(t *testing.T) {
	site := fakeSite(t)
	defer site.Close()
	f := scrape.NewFetcher()
	f.MinDelay = 0
	saved := make(chan string, 10)
	save := func(_ context.Context, d *scrape.Draft, _ string) (string, error) {
		saved <- d.Recipe.Title["en"]
		return "id", nil
	}
	cfg := Config{Enabled: true, IntervalHours: 24, PerSource: 1,
		Sources: []Source{{Name: "fake", Kind: "rss", Enabled: true, URL: site.URL + "/feed"}}}
	r := NewRunner(t.TempDir(), cfg, f, save, func(string) (string, bool) { return "", false })
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	// Wait for the loop to stop writing feeds.json, or Windows can't remove the temp dir.
	defer func() { cancel(); <-done }()
	go func() { r.Loop(ctx, 0); close(done) }()
	select {
	case <-saved:
	case <-time.After(10 * time.Second):
		t.Fatal("the schedule never started the first run")
	}
}
