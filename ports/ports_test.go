package ports

import "testing"

func TestSaveGameName(t *testing.T) {
	cases := []struct{ port, save, want string }{
		{"crispy-doom", "doomsav3.dsg", "3"},
		{"woof", "woofsav0.dsg", "0"},
		{"dsda-doom", "dsda-doom-savegame7.dsg", "7"},
		{"prboom-plus", "prbmsav12.dsg", "12"},
		{"dsda-doom", "", ""},
		{"gzdoom", "save01.zds", "save01.zds"},
	}
	for _, c := range cases {
		if got := SaveGameName(c.port, c.save); got != c.want {
			t.Errorf("SaveGameName(%q, %q) = %q, want %q", c.port, c.save, got, c.want)
		}
	}
}
