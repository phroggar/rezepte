package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"strings"
)

// mustPass prints each mustPass case that failed in a run and fails with
// them: such a case fails the gate whatever its baseline.
func mustPass(runs [][]outcome) error {
	var failed []string
	for _, res := range runs {
		for _, o := range res {
			if o.must && !o.pass && !slices.Contains(failed, o.name) {
				failed = append(failed, o.name)
				fmt.Printf("MUST PASS %s failed\n", o.name)
			}
		}
	}
	if len(failed) > 0 {
		return fmt.Errorf("must-pass cases failed: %s", strings.Join(failed, ", "))
	}
	return nil
}

// outcome is whether one case passed in one run.
type outcome struct {
	name string
	pass bool
	must bool // the case's mustPass: failing it in any run fails the gate
}

// summary is a set's result over its runs: what --baseline keeps.
type summary struct {
	Model   string         `json:"model"`
	Runs    int            `json:"runs"`
	Total   int            `json:"total"`
	Mean    float64        `json:"mean"`
	Worst   int            `json:"worst"`
	PassAll int            `json:"passAll"` // cases that passed in every run
	Cases   map[string]int `json:"cases"`   // case → runs it passed
	// Prompts are the ai.PromptSHA of the system prompts the set's
	// requests carried; none in a baseline written before they were kept.
	Prompts []string `json:"prompts,omitempty"`
}

// summarize prints each case's pass count over the runs, then the mean,
// the worst run and the cases that passed in every run (pass@all). A
// held-out set's cases are counted, never named.
func summarize(set string, runs [][]outcome) summary {
	fmt.Printf("===== %d run(s)\n", len(runs))
	s := summary{Runs: len(runs), Total: len(runs[0]), Cases: map[string]int{}, Worst: -1}
	var names []string
	sum := 0
	for _, res := range runs {
		n := 0
		for _, o := range res {
			if !slices.Contains(names, o.name) {
				names = append(names, o.name)
				s.Cases[o.name] = 0
			}
			if o.pass {
				s.Cases[o.name]++
				n++
			}
		}
		sum += n
		if s.Worst < 0 || n < s.Worst {
			s.Worst = n
		}
	}
	for _, name := range names {
		if !heldOut(set) {
			fmt.Printf("%d/%d %s\n", s.Cases[name], len(runs), name)
		}
		if s.Cases[name] == len(runs) {
			s.PassAll++
		}
	}
	s.Mean = float64(sum) / float64(len(runs))
	fmt.Printf("mean: %.1f/%d, worst run: %d/%d, pass@all: %d/%d\n", s.Mean, s.Total, s.Worst, s.Total, s.PassAll, s.Total)
	return s
}

// baselineFile is model's baseline in dir, one file per model, since
// one model's pass counts say nothing about another's.
func baselineFile(dir, model string) string {
	return filepath.Join(dir, "baseline."+slug(model)+".json")
}

// readBaseline reads file, a summary per set; none without the file.
func readBaseline(file string) (map[string]summary, error) {
	out := map[string]summary{}
	raw, err := os.ReadFile(file)
	if errors.Is(err, os.ErrNotExist) {
		return out, nil
	}
	if err != nil {
		return nil, fmt.Errorf("read baseline: %w", err)
	}
	if err := json.Unmarshal(raw, &out); err != nil {
		return nil, fmt.Errorf("parse %s: %w", file, err)
	}
	return out, nil
}

// writeBaseline keeps s as set's entry in file.
func writeBaseline(file, set string, s summary) error {
	all, err := readBaseline(file)
	if err != nil {
		return err
	}
	all[set] = s
	raw, err := json.MarshalIndent(all, "", "\t")
	if err != nil {
		return fmt.Errorf("baseline: %w", err)
	}
	if err := os.WriteFile(file, append(raw, '\n'), 0o600); err != nil {
		return fmt.Errorf("write baseline: %w", err)
	}
	fmt.Printf("baseline %s written to %s\n", set, file)
	return nil
}

// compareBaseline prints how s differs from set's entry in file and fails
// on a regression of the cases both measured, taken together: their passes
// fall short of what the baseline's rate predicts for this run's runs by
// more than margin. A case's own drop is only printed, since a case flips
// between runs unchanged; a mustPass case fails on its own (mustPass).
func compareBaseline(file, set string, s summary) error {
	all, err := readBaseline(file)
	if err != nil {
		return err
	}
	if len(all) == 0 {
		fmt.Printf("===== no baseline at %s: report only\n", file)
		return nil
	}
	b, ok := all[set]
	if !ok {
		return gated(set, fmt.Errorf("no baseline for %s in %s; write one with --update-baseline", set, file))
	}
	fmt.Printf("===== %s against the baseline (%s, %d runs)\n", set, b.Model, b.Runs)
	if b.Model != s.Model {
		fmt.Printf("note: the baseline measured %s, this run %s\n", b.Model, s.Model)
	}
	if note := promptNote(set, b.Prompts, s.Prompts); note != "" {
		fmt.Println(note)
	}
	fmt.Printf("mean %.1f → %.1f, worst run %d → %d, pass@all %d → %d of %d\n", b.Mean, s.Mean, b.Worst, s.Worst, b.PassAll, s.PassAll, s.Total)
	var want float64
	got, shared := 0, 0
	var newCases, down, up int
	// A held-out case is never named, only counted: a name read is a
	// case to tune on.
	named := !heldOut(set)
	for _, name := range slices.Sorted(maps.Keys(s.Cases)) {
		was, ok := b.Cases[name]
		now := s.Cases[name]
		switch {
		case !ok:
			newCases++
			if named {
				fmt.Printf("new case %s: %d/%d\n", name, now, s.Runs)
			}
			continue
		case now*b.Runs < was*s.Runs:
			down++
			if named {
				fmt.Printf("down %s: %d/%d → %d/%d\n", name, was, b.Runs, now, s.Runs)
			}
		case now*b.Runs > was*s.Runs:
			up++
			if named {
				fmt.Printf("up %s: %d/%d → %d/%d\n", name, was, b.Runs, now, s.Runs)
			}
		}
		want += float64(was*s.Runs) / float64(b.Runs)
		got += now
		shared++
	}
	if !named {
		fmt.Printf("held-out cases: %d down, %d up, %d new\n", down, up, newCases)
	}
	// A run that measured none of the baseline's cases, or left some out,
	// would pass on what it never compared.
	var missing []string
	for _, name := range slices.Sorted(maps.Keys(b.Cases)) {
		if _, ok := s.Cases[name]; !ok {
			missing = append(missing, name)
		}
	}
	switch {
	case len(b.Cases) > 0 && shared == 0:
		return gated(set, fmt.Errorf("%s shares no case with its baseline: were the cases renamed? write a fresh baseline with --update-baseline", set))
	case len(missing) > 0 && named:
		return gated(set, fmt.Errorf("%s lacks %d baseline case(s): %s; write a fresh baseline with --update-baseline if they were removed", set, len(missing), strings.Join(missing, ", ")))
	case len(missing) > 0:
		return gated(set, fmt.Errorf("%s lacks %d baseline case(s)", set, len(missing)))
	}
	m := margin(shared, s.Runs)
	fmt.Printf("shared cases: %d of %.1f passes the baseline predicts, margin %.1f\n", got, want, m)
	if float64(got) < want-m {
		return gated(set, fmt.Errorf("%s regressed: %d passes where the baseline predicts %.1f, more than %.1f fewer", set, got, want, m))
	}
	return nil
}

// promptNote is a warning when the baseline of set measured other system
// prompts than this run, or does not say which ("unknown"), so a prompt
// change landed without a fresh baseline shows; "" when they match.
func promptNote(set string, was, now []string) string {
	if slices.Equal(was, now) {
		return ""
	}
	w := "unknown"
	if len(was) > 0 {
		w = strings.Join(was, ",")
	}
	return fmt.Sprintf("WARNING: the %s baseline measured prompts %s, this run %s: write a fresh baseline with --update-baseline", set, w, strings.Join(now, ","))
}

// gated is err, or for a held-out set nil after printing it: its pass
// counts are kept for comparison only, since tuning on them spoils the
// one set that measures a change honestly.
func gated(set string, err error) error {
	if heldOut(set) {
		fmt.Printf("held-out, report only: %v\n", err)
		return nil
	}
	return err
}

// heldOut says whether set is a held-out set, which only reports counts.
func heldOut(set string) bool { return strings.HasSuffix(set, "-heldout") }

// knownFailing prints the cases of set that failed in every run, so a fix
// shows as "up" against the baseline; of a held-out set only their count.
func knownFailing(set string, s summary) {
	n := 0
	for _, name := range slices.Sorted(maps.Keys(s.Cases)) {
		if s.Cases[name] == 0 {
			n++
			if !heldOut(set) {
				fmt.Printf("known failing %s: 0/%d\n", name, s.Runs)
			}
		}
	}
	if heldOut(set) {
		fmt.Printf("held-out cases failing every run: %d\n", n)
	}
}

// margin is how many passes the shared cases of a set may fall short of
// the baseline before the gate fails: 5% of their case-runs, at least 2,
// so one flipped run never fails a small set.
func margin(cases, runs int) float64 {
	return max(2, float64(cases*runs)/20)
}
