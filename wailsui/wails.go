//go:build wails

package wailsui

import (
	"embed"
	"io/fs"
	"strings"

	"github.com/wailsapp/wails/v3/pkg/application"
)

//go:embed frontend
var assets embed.FS

// Draw starts the desktop user interface built with wails
func Draw() error {
	s := newService()
	frontend, err := fs.Sub(assets, "frontend")
	if err != nil {
		return err
	}

	app := application.New(application.Options{
		Name:        "twad",
		Description: "twad - terminal wad launcher",
		Services:    []application.Service{application.NewService(s)},
		Assets: application.AssetOptions{
			Handler: application.BundledAssetFileServer(frontend),
		},
		Mac: application.MacOptions{
			ApplicationShouldTerminateAfterLastWindowClosed: true,
		},
	})

	window := app.Window.NewWithOptions(application.WebviewWindowOptions{
		Title:            "twad",
		Width:            1280,
		Height:           900,
		MinWidth:         800,
		MinHeight:        500,
		BackgroundColour: application.NewRGB(0, 0, 0),
		URL:              "/",
	})

	s.emit = func(name string, data any) { app.Event.Emit(name, data) }
	s.quit = app.Quit
	s.pickFile = func(title, filterName, pattern string) (string, error) {
		d := app.Dialog.OpenFile().SetTitle(title).CanChooseFiles(true).AttachToWindow(window)
		if pattern != "" {
			d.AddFilter(filterName, pattern)
		}
		return d.PromptForSingleSelection()
	}
	s.pickFolder = func(title, dir string) (string, error) {
		d := app.Dialog.OpenFile().SetTitle(title).
			CanChooseDirectories(true).CanChooseFiles(false).CanCreateDirectories(true).
			AttachToWindow(window)
		if strings.TrimSpace(dir) != "" {
			d.SetDirectory(dir)
		}
		return d.PromptForSingleSelection()
	}

	return app.Run()
}
