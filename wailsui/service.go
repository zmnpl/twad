package wailsui

import (
	"errors"
	"fmt"
	"maps"
	"os"
	"path"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/zmnpl/goidgames"
	"github.com/zmnpl/twad/base"
	"github.com/zmnpl/twad/games"
	"github.com/zmnpl/twad/helper"
	"github.com/zmnpl/twad/ports"
	"github.com/zmnpl/twad/ports/savesStats"
	"github.com/zmnpl/twad/tui/shared"
)

// events sent to the frontend
const (
	eventStatus       = "twad:status"        // text for the status line
	eventGamesChanged = "twad:games-changed" // games need to be reloaded
)

// Service is bound to the frontend; its exported methods can be called from javascript.
// Games are addressed by their index in the games list, as given by State.
type Service struct {
	mu    sync.Mutex
	cfg   *base.Cfg
	hello bool // first start; the frontend shows the hello text

	idgames map[int]goidgames.Idgame // search results and details by id, to download from

	// set up by the wails app; no-ops in tests
	emit       func(name string, data any)
	pickFile   func(title, filterName, pattern string) (string, error)
	pickFolder func(title, dir string) (string, error)
	quit       func()
}

func newService() *Service {
	s := &Service{
		cfg:        base.Config(),
		idgames:    make(map[int]goidgames.Idgame),
		emit:       func(string, any) {},
		pickFile:   func(string, string, string) (string, error) { return "", nil },
		pickFolder: func(string, string) (string, error) { return "", nil },
		quit:       func() {},
	}
	// settings - only when first start of app
	if !s.cfg.Configured {
		s.hello = true
		s.cfg.Configured = true
	}
	return s
}

func (s *Service) status(text string) {
	s.emit(eventStatus, text)
}

// game returns the game at index i; the lock must be held
func (s *Service) game(i int) (*games.Game, error) {
	allGames := games.Games()
	if i < 0 || i >= len(allGames) {
		return nil, fmt.Errorf("there is no game %v", i)
	}
	return allGames[i], nil
}

// texts and general state
//#######################################################################

// Texts holds everything the frontend shows, which doesn't change while running
type Texts struct {
	Dict     shared.Dictionary
	Hello    string // tagged; empty when not on first start
	Subtitle string
	Logo     string
	Credits  string
	Preview  string
	Skills   []string
}

// Texts returns the texts of the ui; color tags as [name], see frontend
func (s *Service) Texts() Texts {
	s.mu.Lock()
	defer s.mu.Unlock()

	t := Texts{
		Dict:     shared.Dict,
		Subtitle: shared.Subtitle,
		Logo:     shared.Logo("title", "secondary"),
		// the headers are colored; the texts below them aren't
		Credits: fmt.Sprintf("%s[white]\n%s\n\n%s[white]\n%s\n\n%s[white]\n%s",
			shared.DoomLogoCreditHeader, shared.CreditDoomLogo,
			"[orange]Wails", "The desktop user interface is built with Wails:\nhttps://wails.io",
			shared.LicenseHeader, shared.MITLicense),
		Preview: shared.PreviewText,
		Skills:  shared.SkillLevels,
	}
	if s.hello {
		t.Hello = shared.HelloText
		s.hello = false
	}
	return t
}

// Mod is a mod of a game
type Mod struct {
	Name string
	Dir  string
	Ok   bool // file exists
}

// GameRow is a game as shown in the games table
type GameRow struct {
	Name    string
	Port    string
	Iwad    string
	Rating  string
	Link    string
	Command string // tagged
	Mods    []Mod
}

// State is what the main view shows
type State struct {
	Games                 []GameRow
	HideHeader            bool
	GameListRelativeWidth int
	DeleteWithoutWarning  bool
}

func (s *Service) State() State {
	s.mu.Lock()
	defer s.mu.Unlock()

	st := State{
		HideHeader:            s.cfg.HideHeader,
		GameListRelativeWidth: s.cfg.GameListRelativeWidth,
		DeleteWithoutWarning:  s.cfg.DeleteWithoutWarning,
	}
	for _, g := range games.Games() {
		row := GameRow{
			Name:    g.Name,
			Port:    g.Port,
			Iwad:    g.Iwad,
			Rating:  g.RatingString(),
			Link:    g.Link,
			Command: shared.StylizeCommandList(g.CommandList(), "[secondary]", "[title]", "[primary]"),
		}
		for _, mod := range g.Mods {
			dir := path.Dir(mod)
			if dir == "." {
				dir = ""
			}
			row.Mods = append(row.Mods, Mod{Name: path.Base(mod), Dir: dir, Ok: base.ModOk(mod)})
		}
		st.Games = append(st.Games, row)
	}
	return st
}

// Quit closes the app
func (s *Service) Quit() {
	s.quit()
}

// stats of the selected game
//#######################################################################

// KV is a key value pair to show
type KV struct {
	Key   string
	Value string
}

// Progress is kills, items and secrets of a level or a whole game
type Progress struct {
	Name         string
	Time         string
	Kills        uint32
	TotalKills   uint32
	Items        uint32
	TotalItems   uint32
	Secrets      uint32
	TotalSecrets uint32
}

func newProgress(lvl savesStats.MapStats) Progress {
	return Progress{
		Name:         strings.ToUpper(lvl.LevelName),
		Time:         fmt.Sprintf("%vm %vs", uint32(lvl.LevelTime/60), lvl.LevelTime%60),
		Kills:        lvl.KillCount,
		TotalKills:   lvl.TotalKills,
		Items:        lvl.ItemCount,
		TotalItems:   lvl.TotalItems,
		Secrets:      lvl.SecretCount,
		TotalSecrets: lvl.TotalSecrets,
	}
}

// Details are the stats of a game
type Details struct {
	Overall []KV
	Maps    int
	Latest  Progress // from the latest savegame
	Pickups []KV     // what the game printed into console
}

func (s *Service) Details(i int) (Details, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	g, err := s.game(i)
	if err != nil {
		return Details{}, err
	}

	added := ""
	if !g.AddEdit.IsZero() {
		added = g.AddEdit.Format("2006-01-02 15:04:05")
	}
	d := Details{
		Overall: []KV{
			{"Added/Edited", added},
			{"URL", g.Link},
			{"# Savegames", strconv.Itoa(g.SaveCount())},
			{"# Demos", strconv.Itoa(g.DemoCount())},
			{"Playtime", fmt.Sprintf("%.2f min", float64(g.Playtime)/1000/60)},
			{"Last Played", g.LastPlayed},
		},
		Maps:   len(g.Stats),
		Latest: newProgress(g.StatsTotal),
	}
	for _, k := range slices.Sorted(maps.Keys(g.ConsoleStats)) {
		d.Pickups = append(d.Pickups, KV{strings.Title("# " + k), strconv.Itoa(g.ConsoleStats[k])})
	}
	return d, nil
}

// launching
//#######################################################################

// launch runs a game in the background; the frontend gets told when it's done
func (s *Service) launch(g *games.Game, run func() error) {
	s.status(fmt.Sprintf("Playing %v ...", g.Name))
	go func() {
		if err := run(); err != nil {
			s.status(fmt.Sprintf("Running %v failed: %v", g.Name, err))
		} else {
			s.status("")
		}
		s.emit(eventGamesChanged, nil)
	}()
}

// Run starts the game
func (s *Service) Run(i int) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	g, err := s.game(i)
	if err != nil {
		return err
	}
	s.launch(g, g.Run)
	return nil
}

// Quickload starts the game from its latest savegame
func (s *Service) Quickload(i int) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	g, err := s.game(i)
	if err != nil {
		return err
	}
	s.launch(g, g.Quickload)
	return nil
}

// WarpInfo holds the choices for the warp dialog
type WarpInfo struct {
	Maps  []string // maps of the mods; the first is empty, for no map
	Skill int      // preselected
}

func (s *Service) WarpInfo(i int) (WarpInfo, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	g, err := s.game(i)
	if err != nil {
		return WarpInfo{}, err
	}
	return WarpInfo{Maps: append([]string{""}, slices.Sorted(maps.Keys(g.ModMaps()))...), Skill: 2}, nil
}

// ValidWarp tells, if the text can be used to warp
func (s *Service) ValidWarp(warp string) bool {
	for _, r := range warp {
		if !shared.WarpStringAcceptance(warp, r) {
			return false
		}
	}
	return true
}

// DemoExists tells, if a demo with that name would get overwritten
func (s *Service) DemoExists(i int, name string) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	g, err := s.game(i)
	return err == nil && name != "" && g.DemoExists(name)
}

// Warp is what the user chose in the warp dialog
type Warp struct {
	Warp  string // episode and map
	Map   string // map from a mod; takes precedence
	Skill int
	Demo  string // record a demo with this name
}

func (s *Service) Warp(i int, w Warp) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	g, err := s.game(i)
	if err != nil {
		return err
	}
	if !s.ValidWarp(w.Warp) {
		return fmt.Errorf("cannot warp to %q", w.Warp)
	}
	modMaps := g.ModMaps()
	episode, level := shared.SplitWarpString(w.Warp)

	mapName := modMaps[w.Map] // "" when no map was chosen
	s.launch(g, func() error { return g.Start(mapName, episode, level, w.Skill, w.Demo) })
	return nil
}

// demos and savegames
//#######################################################################

// Entry is an item of a list with some info about it
type Entry struct {
	Name string
	Info string
}

func demoEntries(demos []os.DirEntry) []Entry {
	entries := make([]Entry, 0, len(demos))
	for _, demo := range demos {
		t, size := time.Now(), int64(0)
		if di, err := demo.Info(); err == nil {
			t, size = di.ModTime(), di.Size()
		}
		entries = append(entries, Entry{
			Name: demo.Name(),
			Info: fmt.Sprintf("%v (%.2f KiB)", t.Format("2006-01-02 15:04"), float32(size)/1024),
		})
	}
	return entries
}

func (s *Service) Demos(i int) ([]Entry, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	g, err := s.game(i)
	if err != nil {
		return nil, err
	}
	demos, err := g.Demos()
	if err != nil {
		return nil, err
	}
	return demoEntries(demos), nil
}

func (s *Service) PlayDemo(i int, name string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	g, err := s.game(i)
	if err != nil {
		return err
	}
	s.launch(g, func() error { return g.PlayDemo(name) })
	return nil
}

// RemoveDemo deletes the demo and returns the remaining ones
func (s *Service) RemoveDemo(i int, name string) ([]Entry, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	g, err := s.game(i)
	if err != nil {
		return nil, err
	}
	demos, err := g.RemoveDemo(name)
	if err != nil {
		return nil, err
	}
	games.Persist()
	return demoEntries(demos), nil
}

// Savegame is a savegame including the stats of its levels
type Savegame struct {
	Title  string
	Info   string
	Levels []Progress // totals first
}

func (s *Service) Savegames(i int) ([]Savegame, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	g, err := s.game(i)
	if err != nil {
		return nil, err
	}

	var saves []Savegame
	for _, sg := range g.LoadSavegames() {
		save := Savegame{Title: sg.Meta.Title, Levels: []Progress{newProgress(savesStats.SummarizeStats(sg.Levels))}}
		if sg.FI != nil {
			save.Info = fmt.Sprintf("%v (%v)", sg.FI.Name(), sg.FI.ModTime().Format("2006-01-02 15:04:05"))
		}
		for _, lvl := range sg.ReversedLevels() {
			save.Levels = append(save.Levels, newProgress(lvl))
		}
		saves = append(saves, save)
	}
	return saves, nil
}

// games list
//#######################################################################

func (s *Service) Rate(i, increment int) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	g, err := s.game(i)
	if err != nil {
		return err
	}
	g.Rate(increment)
	return games.Persist()
}

func (s *Service) RemoveGame(i int) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if _, err := s.game(i); err != nil {
		return err
	}
	games.RemoveGameAt(i)
	return nil
}

func (s *Service) SortGames() {
	s.mu.Lock()
	defer s.mu.Unlock()
	games.SortAlph()
}

func (s *Service) VisitURL(i int) error {
	s.mu.Lock()
	g, err := s.game(i)
	if err != nil {
		s.mu.Unlock()
		return err
	}
	link := g.Link
	s.mu.Unlock()

	// checks if the url is reachable first; that takes a moment
	helper.Openbrowser(link)
	return nil
}

// add / edit game
//#######################################################################

// GameForm holds the values of the add/edit dialog
type GameForm struct {
	Name         string
	Port         string
	Iwad         string
	OwnCfg       bool
	SharedConfig string
	Link         string
	Environment  string
	Params       string

	// choices
	Ports []string
	Iwads []string
}

// optionsOf returns the configured options; the current value, when nothing is configured
func optionsOf(configured []string, current string) []string {
	if len(configured) == 0 {
		return []string{current}
	}
	return configured
}

// GameForm returns the values for editing game i; a new game for i < 0
func (s *Service) GameForm(i int) (GameForm, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	var g *games.Game
	if i < 0 {
		port, iwad := "", ""
		if len(s.cfg.Ports) > 0 {
			port = s.cfg.Ports[0]
		}
		if len(s.cfg.IWADs) > 0 {
			iwad = s.cfg.IWADs[0]
		}
		newGame := games.NewGame("", port, "", iwad)
		g = &newGame
	} else {
		var err error
		if g, err = s.game(i); err != nil {
			return GameForm{}, err
		}
	}

	return GameForm{
		Name:         g.Name,
		Port:         g.Port,
		Iwad:         g.Iwad,
		OwnCfg:       g.PersonalPortCfg,
		SharedConfig: g.SharedConfig,
		Link:         g.Link,
		Environment:  g.EnvironmentString(),
		Params:       g.ParamsString(),
		Ports:        optionsOf(s.cfg.Ports, g.Port),
		Iwads:        optionsOf(s.cfg.IWADs, g.Iwad),
	}, nil
}

// SharedConfigs are the configs, which can be shared between games of a source port
type SharedConfigs struct {
	Extension string
	Configs   []string
}

func (s *Service) SharedConfigs(port string) SharedConfigs {
	return SharedConfigs{
		Extension: ports.ConfigFileExtension(port),
		Configs:   base.GetSharedGameConfigs(port),
	}
}

// SaveGame stores the form as game i; adds a new game for i < 0.
// It returns the index of the game.
func (s *Service) SaveGame(i int, f GameForm) (int, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	var g *games.Game
	if i < 0 {
		newGame := games.NewGame("", "", "", "")
		g = &newGame
	} else {
		var err error
		if g, err = s.game(i); err != nil {
			return i, err
		}
	}

	sharedCfg := strings.TrimSpace(f.SharedConfig)
	if ext := ports.ConfigFileExtension(f.Port); sharedCfg != "" && !strings.HasSuffix(strings.ToLower(sharedCfg), ext) {
		sharedCfg += ext
	}

	if err := games.NameConflict(g, strings.TrimSpace(f.Name)); err != nil {
		return i, err
	}
	g.Name = strings.TrimSpace(f.Name)
	g.Port = f.Port
	g.Iwad = f.Iwad
	g.PersonalPortCfg = f.OwnCfg
	g.SharedConfig = sharedCfg
	g.Environment = shared.SplitParams(f.Environment)
	g.CustomParameters = shared.SplitParams(f.Params)
	g.Link = strings.TrimSpace(f.Link)

	if i < 0 {
		games.AddGame(*g)
		i = games.GameCount() - 1
	}
	if err := games.Persist(); err != nil {
		return i, fmt.Errorf("saving games failed: %w", err)
	}
	return i, nil
}

// mods
//#######################################################################

func (s *Service) RemoveMod(i, mod int) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	g, err := s.game(i)
	if err != nil {
		return err
	}
	if mod < 0 || mod >= len(g.Mods) {
		return fmt.Errorf("there is no mod %v", mod)
	}
	g.RemoveMod(mod)
	return games.Persist()
}

// MoveMod switches the mod with its neighbour; changes the load order
func (s *Service) MoveMod(i, mod, to int) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	g, err := s.game(i)
	if err != nil {
		return err
	}
	if mod < 0 || mod >= len(g.Mods) || to < 0 || to >= len(g.Mods) {
		return nil
	}
	g.SwitchMods(mod, to)
	return games.Persist()
}

// FileEntry is a file or folder to pick from
type FileEntry struct {
	Name string
	Path string
	Dir  bool
}

// ModRoot is the folder to pick mods from
func (s *Service) ModRoot() (string, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if _, err := os.Stat(s.cfg.WadDir); err != nil {
		return "", err
	}
	return s.cfg.WadDir, nil
}

// ListMods returns the folders and mods in dir
func (s *Service) ListMods(dir string) ([]FileEntry, error) {
	s.mu.Lock()
	extensions := s.cfg.ModExtensions
	s.mu.Unlock()

	files, err := os.ReadDir(dir)
	if err != nil {
		return nil, err
	}
	files = helper.FilterExtensions(files, extensions, true)
	slices.SortFunc(files, func(a, b os.DirEntry) int {
		return strings.Compare(strings.ToLower(a.Name()), strings.ToLower(b.Name()))
	})

	entries := make([]FileEntry, 0, len(files))
	for _, file := range files {
		entries = append(entries, FileEntry{Name: file.Name(), Path: filepath.Join(dir, file.Name()), Dir: file.IsDir()})
	}
	return entries, nil
}

// AddMod adds the file to the game; it needs to be inside the WAD dir
func (s *Service) AddMod(i int, file string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	g, err := s.game(i)
	if err != nil {
		return err
	}
	mod, err := filepath.Rel(s.cfg.WadDir, file)
	if err != nil || mod == ".." || strings.HasPrefix(mod, ".."+string(filepath.Separator)) {
		return fmt.Errorf("%v is not inside the WAD dir %v", file, s.cfg.WadDir)
	}
	g.AddMod(filepath.ToSlash(mod))
	return nil
}

// archive import
//#######################################################################

// PickArchive lets the user choose an archive with the file dialog; empty when canceled
func (s *Service) PickArchive() (string, error) {
	return s.pickFile(shared.Dict.ZipSelectTitle, "Archives", "*.zip;*.tar.gz;*.rar")
}

// ImportName suggests the folder name for importing an archive
func (s *Service) ImportName(archive string) string {
	return strings.TrimSuffix(filepath.Base(archive), filepath.Ext(archive))
}

// Check is the result of validating a value
type Check struct {
	Msg string
	Ok  bool
}

// CheckImportName tells, if the archive can be imported to a folder with that name
func (s *Service) CheckImportName(name string) Check {
	s.mu.Lock()
	defer s.mu.Unlock()
	if !helper.IsFileNameValid(name) {
		return Check{shared.Dict.ZipImportToBadNameLabel, false}
	}
	if _, err := os.Stat(path.Join(s.cfg.WadDir, name)); !os.IsNotExist(err) {
		return Check{shared.Dict.ZipImportToExistsLabel, false}
	}
	return Check{"", true}
}

// ImportArchive extracts the archive into the folder name in the WAD dir
func (s *Service) ImportArchive(archive, name string) error {
	// test file name again
	if !helper.IsFileNameValid(name) {
		return fmt.Errorf("%v\n%v", shared.Dict.ZipImportNameInvalid, shared.Dict.ZipImportNameInvalidReasons)
	}
	// test if provided zip exists
	if _, err := os.Stat(archive); err != nil {
		return fmt.Errorf("%v: %w", shared.Dict.ZipImportArchiveNotFound, err)
	}

	s.status("Importing " + filepath.Base(archive) + " ...")
	defer s.status("")
	if err := base.ImportArchive(archive, name); err != nil {
		return fmt.Errorf("%v: %w", shared.Dict.ZipImportFailed, err)
	}
	return nil
}

// options
//#######################################################################

// Options are the settings of the options dialog
type Options struct {
	WadDir                string
	Iwads                 string
	Ports                 []string // always base.MAX_SOURCE_PORTS
	UseTerminalColors     bool
	DeleteWithoutWarning  bool
	HideHeader            bool
	GameListRelativeWidth int
}

func (s *Service) Options() Options {
	s.mu.Lock()
	defer s.mu.Unlock()
	c := s.cfg

	o := Options{
		WadDir:                c.WadDir,
		Iwads:                 strings.Join(c.IWADs, ","),
		Ports:                 make([]string, base.MAX_SOURCE_PORTS),
		UseTerminalColors:     c.UseTerminalColors,
		DeleteWithoutWarning:  c.DeleteWithoutWarning,
		HideHeader:            c.HideHeader,
		GameListRelativeWidth: c.GameListRelativeWidth,
	}
	copy(o.Ports, c.Ports)
	return o
}

func (s *Service) CheckWadDir(dir string) Check {
	// does this path exist?
	if _, err := os.Stat(dir); os.IsNotExist(err) {
		return Check{shared.Dict.OptsErrPathDoesntExist, false}
	}
	// check if selected path contains any iwads
	if hasIwad, err := base.PathHasIwads(dir); !hasIwad {
		if err != nil {
			return Check{"(" + err.Error() + ")", false}
		}
		return Check{shared.Dict.OptsErrPathNoIWads, false}
	}
	return Check{shared.Dict.OptsLooksGood, true}
}

func (s *Service) CheckSourcePort(sp string) Check {
	sp = strings.TrimSpace(sp)
	if sp == "" {
		return Check{"", true}
	}
	if _, err := os.Stat(sp); err == nil || shared.CommandExists(sp) {
		return Check{shared.Dict.OptsLooksGood, true}
	}
	return Check{shared.Dict.OptsErrPathDoesntExist, false}
}

// PickWadDir lets the user choose the WAD dir with the folder dialog; empty when canceled
func (s *Service) PickWadDir(current string) (string, error) {
	return s.pickFolder(shared.Dict.OptsPathLabel, current)
}

// PickSourcePort lets the user choose a source port executable; empty when canceled
func (s *Service) PickSourcePort() (string, error) {
	return s.pickFile(shared.Dict.OptsSourcePortLabel, "", "")
}

func (s *Service) SaveOptions(o Options) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	c := s.cfg

	if o.GameListRelativeWidth <= 0 || o.GameListRelativeWidth > 100 {
		return errors.New(shared.Dict.OptsGamesListRelativeWitdh + ": must be between 1 and 100")
	}

	c.WadDir = strings.TrimSpace(o.WadDir)
	c.Ports = make([]string, 0, base.MAX_SOURCE_PORTS)
	for _, sp := range o.Ports {
		if sp = strings.TrimSpace(sp); sp != "" && len(c.Ports) < base.MAX_SOURCE_PORTS {
			c.Ports = append(c.Ports, sp)
		}
	}
	c.IWADs = nil
	for _, iwad := range strings.Split(o.Iwads, ",") {
		if iwad = strings.TrimSpace(iwad); iwad != "" {
			c.IWADs = append(c.IWADs, iwad)
		}
	}
	c.UseTerminalColors = o.UseTerminalColors
	c.DeleteWithoutWarning = o.DeleteWithoutWarning
	c.HideHeader = o.HideHeader
	c.GameListRelativeWidth = o.GameListRelativeWidth

	base.EnableBasePath()
	if err := base.Persist(); err != nil {
		return fmt.Errorf("saving options failed: %w", err)
	}
	return nil
}

// idgames
//#######################################################################

func (s *Service) keepIdgames(found []goidgames.Idgame) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, g := range found {
		if _, ok := s.idgames[g.Id]; !ok {
			s.idgames[g.Id] = g
		}
	}
}

// IdgamesLatest returns the latest uploads to the idgames archive
func (s *Service) IdgamesLatest() ([]goidgames.Idgame, error) {
	found, err := goidgames.LatestFiles(50, 0)
	s.keepIdgames(found)
	return found, err
}

// IdgamesSearch searches the idgames archive by title, file name and author
func (s *Service) IdgamesSearch(query string) ([]goidgames.Idgame, error) {
	query = strings.TrimSpace(query)
	if len(query) < 3 {
		return nil, errors.New("Query must at least be 3 characters.")
	}

	found, err := goidgames.SearchMultipleTypes(query,
		[]string{goidgames.SEARCH_TYPE_TITLE, goidgames.SEARCH_TYPE_FILENAME, goidgames.SEARCH_TYPE_AUTHOR},
		goidgames.SEARCH_SORT_RATING, goidgames.SEARCH_SORT_DESC)

	// the same file can be found by several types
	seen := make(map[int]bool)
	results := make([]goidgames.Idgame, 0, len(found))
	for _, g := range found {
		if !seen[g.Id] {
			seen[g.Id] = true
			results = append(results, g)
		}
	}
	s.keepIdgames(results)
	return results, err
}

// IdgamesDetails returns the full data of a file; search results lack the text file
func (s *Service) IdgamesDetails(id int) (goidgames.Idgame, error) {
	g, err := goidgames.Get(id, "")
	if err != nil {
		return g, err
	}
	s.mu.Lock()
	s.idgames[id] = g
	s.mu.Unlock()
	return g, nil
}

// IdgamesDownloadPath is where downloads go to
func (s *Service) IdgamesDownloadPath() string {
	return base.DOWNLOAD_PATH()
}

// IdgamesDownload downloads the file and returns where it was put; progress goes to the status line
func (s *Service) IdgamesDownload(id int) (string, error) {
	s.mu.Lock()
	g, ok := s.idgames[id]
	s.mu.Unlock()
	if !ok {
		return "", fmt.Errorf("unknown idgames file %v", id)
	}

	defer s.status("")
	return base.DownloadIdGame(g, base.DOWNLOAD_PATH(), func(total uint64) {
		s.status(fmt.Sprintf("Downloading %v ... %v complete", g.Title, total))
	})
}
