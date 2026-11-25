//go:build wails

package main

import "github.com/zmnpl/twad/wailsui"

// drawWails starts the desktop user interface
func drawWails() error {
	return wailsui.Draw()
}
