//go:build !wails

package main

import "errors"

// drawWails fails; the desktop user interface needs a build with the wails tag
func drawWails() error {
	return errors.New("this build has no desktop ui; build it with: go build -tags wails,gtk3")
}
