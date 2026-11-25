package games

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"sync"

	"github.com/zmnpl/twad/base"
)

// GameList holds all the games configured
// pointers, so a game keeps its address while the list changes; a running game updates the right one
type GameList []*Game

var (
	once            sync.Once
	instance        GameList
	changeListeners []func()
	gamesJSONName   = "games.json"
	// loadErr is set when an existing games file couldn't be loaded;
	// persisting is refused then, so the games don't get overwritten with an empty list
	loadErr   error
	persistMu sync.Mutex
)

func init() {
	Games()
	changeListeners = make([]func(), 0)
}

// Games sets up and returns the singleton instance of games
func Games() GameList {
	once.Do(func() {
		instance = make(GameList, 0)
		loadErr = loadGames()
	})
	return instance
}

// LoadError returns the error, if the existing games file couldn't be loaded
func LoadError() error {
	Games()
	return loadErr
}

// InformChangeListeners triggers the given function for each registered listener
func InformChangeListeners() {
	for _, f := range changeListeners {
		f()
	}
}

// RegisterChangeListener takes functions, that should get executed once
// configuration change
func RegisterChangeListener(f func()) {
	changeListeners = append(changeListeners, f)
}

// AddGame adds a game to the list
// this triggers the list to be written to disk as well
func AddGame(g Game) {
	instance = append(instance, &g)
	InformChangeListeners()
	Persist()
}

// RemoveGameAt removes the game at the given index
func RemoveGameAt(i int) {
	instance = append(instance[:i], instance[i+1:]...)
	InformChangeListeners()
	Persist()
}

// SortAlph sorts games alphabetically
func SortAlph() {
	sort.Slice(instance, func(i, j int) bool {
		return instance[i].Name < instance[j].Name
	})
	Persist()
}

// GameCount returns the number of games available
func GameCount() int {
	return len(instance)
}

// Persist writes all games into the according JSON file
func Persist() error {
	if loadErr != nil {
		return fmt.Errorf("not saving games, because they couldn't be loaded: %w", loadErr)
	}

	persistMu.Lock()
	defer persistMu.Unlock()

	gamesJSON, err := json.MarshalIndent(instance, "", "    ")
	if err != nil {
		return err
	}

	return base.WriteFileAtomic(gamesJSONPath(), gamesJSON)
}

func gamesJSONPath() string {
	return filepath.Join(base.GetConfigFolder(), gamesJSONName)
}

func loadGames() error {
	content, err := os.ReadFile(gamesJSONPath())
	if os.IsNotExist(err) {
		return nil
	}
	if err != nil {
		return err
	}

	err = json.Unmarshal(content, &instance)
	if err != nil {
		instance = make(GameList, 0)
		return fmt.Errorf("%s: %w", gamesJSONPath(), err)
	}

	// not in goroutines: the ui and Persist read these right away
	for _, g := range instance {
		g.ReadLatestStats()
	}

	return nil
}
