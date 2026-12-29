package savesStats

import (
	"os"
	"path/filepath"
	"testing"
)

func TestGetBoomStatsSkipsNonMatchingLines(t *testing.T) {
	path := filepath.Join(t.TempDir(), "levelstat.txt")
	content := "\nMAP01 - 0:42.17 (0:30)  K: 5/10  I: 2/4  S: 1/2\nsome other line\n"
	if err := os.WriteFile(path, []byte(content), 0o644); err != nil {
		t.Fatal(err)
	}
	maps, err := GetBoomStats(path)
	if err != nil {
		t.Fatal(err)
	}
	if len(maps) != 1 || maps[0].LevelName != "MAP01" || maps[0].KillCount != 5 || maps[0].TotalSecrets != 2 {
		t.Fatalf("unexpected stats: %+v", maps)
	}
}
