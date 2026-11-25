package games

import (
	"os/exec"
	"path/filepath"
	"slices"
	"sync"
	"testing"

	"github.com/zmnpl/twad/base"
)

func TestLaunchParams(t *testing.T) {
	newHome(t)
	saves := filepath.Join(base.GetSavegameFolder(), "AeonDM")
	demos := filepath.Join(base.GetDemoFolder(), "AeonDM")

	for _, tc := range []struct {
		port string
		rcfg func(g *Game) runOptionSet
		want []string
	}{
		{"gzdoom", func(g *Game) runOptionSet { return g.startConfig("aeon22", 1, 3, 2, "") },
			[]string{"-iwad", "doom2.wad", "-file", "aeon.pk3", "-savedir", saves, "+map", "aeon22", "-skill", "3", "-fast"}},
		{"prboom-plus", func(g *Game) runOptionSet { return g.startConfig("", 1, 3, 3, "d1") },
			[]string{"-iwad", "doom2.wad", "-file", "aeon.pk3", "-save", saves, "-levelstat", "-warp", "1", "3", "-skill", "4", "-record", demos + "/d1", "-fast"}},
		{"chocolate-doom", func(g *Game) runOptionSet { return newRunConfig() },
			[]string{"-iwad", "doom2.wad", "-file", "aeon.pk3", "-savedir", saves, "-statdump", saves + "/statdump.txt", "-fast"}},
	} {
		g := NewGame("Aeon DM", tc.port, "", "doom2.wad")
		g.Mods = []string{"aeon.pk3"}
		g.CustomParameters = []string{"-fast"}
		if got := g.getLaunchParams(tc.rcfg(&g)); !slices.Equal(got, tc.want) {
			t.Errorf("%v:\n got %q\nwant %q", tc.port, got, tc.want)
		}
	}
}

func TestParseMapLine(t *testing.T) {
	for line, want := range map[string][2]string{
		`map aeon22 "Decayed and Conquered"`: {"aeon22", "Decayed and Conquered"},
		"\tMAP MAP01 lookup HUSTR_1":         {"MAP01", "MAP01"},
		`map E1M1 "Hangar" {`:                {"E1M1", "Hangar"},
	} {
		name, title, ok := parseMapLine(line)
		if !ok || name != want[0] || title != want[1] {
			t.Errorf("%q: got %q %q %v", line, name, title, ok)
		}
	}
	for _, line := range []string{"mapinfo", "mapname = x", "map", ""} {
		if _, _, ok := parseMapLine(line); ok {
			t.Errorf("%q should not be a map", line)
		}
	}
}

func TestFolderNames(t *testing.T) {
	newHome(t)
	if a, b := cleansedName("ドゥーム"), cleansedName("ヘレティック"); a == "" || a == b {
		t.Errorf("names without ascii letters need their own folders: %q %q", a, b)
	}

	AddGame(NewGame("Doom2", "gzdoom", "", ""))
	if err := NameConflict(nil, "Doom 2!"); err == nil {
		t.Error("Doom 2! would share folders with Doom2")
	}
	if err := NameConflict(Games()[0], "Doom 2"); err != nil {
		t.Errorf("renaming a game itself is fine: %v", err)
	}
}

func TestGamesKeepTheirAddress(t *testing.T) {
	newHome(t)
	AddGame(NewGame("A", "gzdoom", "", ""))
	AddGame(NewGame("B", "gzdoom", "", ""))
	running := Games()[1] // like a game launched in the background

	RemoveGameAt(0)
	for i := range 10 {
		AddGame(NewGame(string(rune('C'+i)), "gzdoom", "", ""))
	}
	running.Playtime = 42

	if Games()[0].Name != "B" || Games()[0].Playtime != 42 {
		t.Errorf("playtime went to %q", Games()[0].Name)
	}
}

func TestRunSavesAndReportsErrors(t *testing.T) {
	if _, err := exec.LookPath("false"); err != nil {
		t.Skip("needs true and false")
	}
	newHome(t)
	AddGame(NewGame("Ok", "true", "", ""))
	AddGame(NewGame("Broken", "false", "", ""))

	if err := Games()[0].Run(); err != nil {
		t.Fatal(err)
	}
	once = sync.Once{} // load again from disk
	if Games()[0].LastPlayed == "" {
		t.Error("the session wasn't saved")
	}

	if err := Games()[1].Run(); err == nil {
		t.Error("expected the error of the port")
	}
}
