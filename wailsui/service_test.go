package wailsui

import (
	"os"
	"reflect"
	"regexp"
	"slices"
	"strings"
	"testing"
)

// the frontend calls the service by name; renaming a method or the package breaks it silently
func TestFrontendCallsExistingMethods(t *testing.T) {
	js, err := os.ReadFile("frontend/app.js")
	if err != nil {
		t.Fatal(err)
	}

	typ := reflect.TypeFor[*Service]()
	prefix := typ.Elem().PkgPath() + "." + typ.Elem().Name() + "."
	if !strings.Contains(string(js), `"`+prefix+`"`) {
		t.Errorf("frontend doesn't call the service as %q", prefix)
	}

	calls := regexp.MustCompile(`api\.([A-Za-z]+)\(`).FindAllStringSubmatch(string(js), -1)
	if len(calls) == 0 {
		t.Fatal("found no calls of the service in the frontend")
	}
	for _, c := range calls {
		if _, ok := typ.MethodByName(c[1]); !ok {
			t.Errorf("frontend calls %v, which the service doesn't have", c[1])
		}
	}
}

func TestValidWarp(t *testing.T) {
	s := &Service{}
	for warp, want := range map[string]bool{
		"":       true,
		"1":      true,
		"1 4":    true,
		"32":     true,
		"e1m1":   false,
		"1 2 3 ": false, // too long
	} {
		if got := s.ValidWarp(warp); got != want {
			t.Errorf("ValidWarp(%q) = %v, want %v", warp, got, want)
		}
	}
}

func TestOptionsOf(t *testing.T) {
	if got := optionsOf(nil, "gzdoom"); !slices.Equal(got, []string{"gzdoom"}) {
		t.Errorf("without configured options: %v", got)
	}
	configured := []string{"woof", "dsda-doom"}
	if got := optionsOf(configured, "gzdoom"); !slices.Equal(got, configured) {
		t.Errorf("with configured options: %v", got)
	}
}

func TestCheckSourcePort(t *testing.T) {
	s := &Service{}
	if c := s.CheckSourcePort("  "); !c.Ok || c.Msg != "" {
		t.Errorf("empty source port: %+v", c)
	}
	if c := s.CheckSourcePort(os.Args[0]); !c.Ok {
		t.Errorf("existing file: %+v", c)
	}
	if c := s.CheckSourcePort("/does/not/exist/gzdoom"); c.Ok {
		t.Errorf("missing file: %+v", c)
	}
}
