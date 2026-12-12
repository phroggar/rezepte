// Command aieval measures an OpenAI-compatible model on the recipe pages in
// internal/ai/testdata/eval: seconds to the first content byte, seconds in
// total, the answer and what the import makes of it. With --source own it
// sends the cases in own.json there as a member's own text instead and
// checks the recipe against what each text says. With --source refine it
// sends the cases in refine.json as a refine of a stored recipe and checks
// the changes the model answers as the app reads them (ai.ReadRefine). With --source
// list it sends the cases in list.json as a member's text for a shopping
// list and checks the items as the list import reads them. --runs N asks
// every case N times and fails when one fails in any run; --baseline
// compares the result with the one kept for the model instead. It is a manual tool:
//
//	mise run ai:eval -- --base-url http://ollama:11434/v1 --model gemma4:e4b
package main

import (
	"cmp"
	"errors"
	"flag"
	"fmt"
	"os"
	"path/filepath"
	"slices"

	"github.com/s-frei/rezepte/service/internal/ai"
)

func main() {
	if err := run(); err != nil {
		fmt.Fprintln(os.Stderr, "aieval:", err)
		os.Exit(1)
	}
}

func run() error {
	baseURL := flag.String("base-url", os.Getenv("RZP_AI_URL"), "the model's OpenAI-compatible address, e.g. http://ollama:11434/v1")
	model := flag.String("model", os.Getenv("RZP_AI_MODEL"), "the model id, e.g. gemma4:e4b")
	key := flag.String("key", os.Getenv("RZP_AI_KEY"), "API key, if the host wants one (never printed; RZP_AI_KEY keeps it out of the shell history)")
	mode := flag.String("mode", "photo", "photo sends each image, text sends <image>.txt beside it")
	locale := flag.String("locale", "en", "language of the prompt")
	dir := flag.String("dir", "internal/ai/testdata/eval", "folder with the page images")
	all := flag.Bool("all", false, "send all images as one scan, as the app does, instead of one request per image")
	source := flag.String("source", "pages", "pages sends the page images, own sends the cases in <dir>/own.json as a member's own text, refine the cases in <dir>/refine.json as a refine, list the cases in <dir>/list.json as a shopping list")
	flag.StringVar(&dumpDir, "dump", "", "write each request to <dump>/<source>/<case>/ instead of asking the model")
	flag.StringVar(&answersDir, "answers", "", "score <answers>/<source>/<case>/answer.txt instead of asking the model, with --runs N <answers>/run<R>/…; --model names who wrote them")
	flag.IntVar(&jobs, "jobs", 2, "cases asked at once; Ollama answers two at once on its own, more only with OLLAMA_NUM_PARALLEL")
	runs := flag.Int("runs", 1, "ask every case this many times and print each case's pass count, the mean and the worst run")
	heldout := flag.Bool("heldout", false, "with --source refine, send the held-out cases in <dir>/refine-heldout.json instead; score them once, never tune on them")
	baseline := flag.String("baseline", "", "compare the result with this set's entry in <baseline>/baseline.<model>.json and report regressions; without that file only report")
	update := flag.Bool("update-baseline", false, "write the result into the model's file in --baseline instead of comparing")
	trace := flag.String("trace", "", "read the trace folder REZEPTE_AI_TRACE wrote as the one case: score its answer.txt as the app reads it, with --ask send its input to the model instead")
	reask := flag.Bool("ask", false, "with --trace, build the trace's request with the current prompts and send it to the model")
	cache := flag.Bool("cache", false, "keep each answer in --cache-dir under a hash of the request body, the Ollama model digest and the run, and ask only the requests without one")
	userCache, _ := os.UserCacheDir()
	cacheIn := flag.String("cache-dir", filepath.Join(userCache, "rezepte", "aieval"), "where --cache keeps the answers")
	flag.BoolVar(&recache, "recache", false, "with --cache, ask every request again and keep its new answer")
	flag.Parse()
	if err := checkFlags(*trace, *reask, *runs, *source, *heldout); err != nil {
		flag.Usage()
		return err
	}
	if *trace != "" && !*reask && dumpDir == "" && answersDir == "" {
		answersDir = filepath.Dir(*trace) // the trace's own answer.txt
	}
	if dumpDir != "" || answersDir != "" { // no model is asked
		*baseURL, *model = cmp.Or(*baseURL, "-"), cmp.Or(*model, "-")
	}
	if *baseURL == "" || *model == "" || (*mode != "photo" && *mode != "text") || !slices.Contains([]string{"pages", "own", "refine", "list"}, *source) || *runs < 1 || jobs < 1 {
		flag.Usage()
		return errors.New("--base-url and --model are required, --mode is photo or text, --source pages, own, refine or list, --runs and --jobs at least 1")
	}
	base, err := ai.NormalizeBaseURL(*baseURL)
	if err != nil {
		return fmt.Errorf("--base-url %q: %w", *baseURL, err)
	}
	m := ai.Model{Name: "eval", BaseURL: base, Key: *key, ModelID: *model}
	if *cache {
		if dumpDir != "" || answersDir != "" {
			return errors.New("--cache keeps the model's answers: it needs a model to ask, not --dump, --answers or --trace without --ask")
		}
		if err := os.MkdirAll(*cacheIn, 0o700); err != nil {
			return fmt.Errorf("--cache-dir: %w", err)
		}
		cacheDir = *cacheIn
		modelDigest = ollamaDigest(base, *model)
		fmt.Printf("cache: %s, model digest %q\n", cacheDir, modelDigest) // "" when the host names no build
	}
	c := ai.NewClient()
	once := func() ([]outcome, error) {
		if *trace != "" {
			return runTrace(c, m, *trace)
		}
		switch *source {
		case "own":
			return runOwn(c, m, filepath.Join(*dir, "own.json"))
		case "refine":
			file := "refine.json"
			if *heldout {
				file = "refine-heldout.json"
			}
			return runRefine(c, m, *dir, file)
		case "list":
			return runList(c, m, filepath.Join(*dir, "list.json"))
		}
		md := ai.ModePhoto
		if *mode == "text" {
			md = ai.ModeText
		}
		return runPages(c, m, *dir, *locale, md, *all)
	}
	if dumpDir != "" {
		_, err := once()
		return err
	}
	var results [][]outcome
	answers := answersDir
	for r := range *runs {
		runIndex = r + 1
		if *runs > 1 {
			fmt.Printf("##### run %d of %d\n", r+1, *runs)
			if answers != "" { // each run's answers in a folder of its own
				answersDir = filepath.Join(answers, fmt.Sprintf("run%d", r+1))
			}
		}
		res, err := once()
		if err != nil {
			return err
		}
		results = append(results, res)
	}
	fmt.Printf("===== model: %s\n", *model) // under --answers, whoever --model says wrote them
	if cacheDir != "" {
		fmt.Printf("cache: %d cached, %d asked\n", nCached.Load(), nAsked.Load())
	}
	set := *source
	switch {
	case *source == "pages":
		set += "-" + *locale + "-" + *mode
		if *all {
			set += "-all"
		}
	case *heldout:
		set += "-heldout"
	}
	sum := summarize(set, results)
	must := mustPass(results)
	if *baseline == "" {
		if sum.PassAll < sum.Total {
			return errors.Join(fmt.Errorf("%d of %d cases failed in at least one run", sum.Total-sum.PassAll, sum.Total), must)
		}
		return must
	}
	sum.Model, sum.Prompts = *model, promptSHAs()
	file := baselineFile(*baseline, *model)
	if *update {
		err = writeBaseline(file, set, sum)
	} else {
		err = compareBaseline(file, set, sum)
	}
	knownFailing(set, sum)
	return errors.Join(err, must)
}

// checkFlags refuses --ask without --trace, --runs above 1 on a trace's
// one recorded answer, which would read run<R>/ folders it lacks, and
// --heldout off the refine set, the only one with held-out cases, where it
// would score the set itself under the held-out name.
func checkFlags(trace string, ask bool, runs int, source string, heldout bool) error {
	switch {
	case ask && trace == "":
		return errors.New("--ask needs --trace")
	case trace != "" && !ask && runs > 1:
		return errors.New("--trace reads one recorded answer: --runs above 1 needs --ask")
	case heldout && source != "refine":
		return errors.New("--heldout needs --source refine")
	}
	return nil
}
