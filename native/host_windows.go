package main

import (
	"encoding/binary"
	"encoding/json"
	"errors"
	"io"
	"os"
	"path/filepath"
	"regexp"
)

type object = map[string]any
type request struct {
	ID          int `json:"id"`
	Action      string
	Profile     string
	Platform    string
	AccountID   string
	Chunk       string
	Name        string
	Type        string
	Title       string
	Description string
	Upload      bool
	Minimized   bool
}

var profileID = regexp.MustCompile("^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$")
var originID = regexp.MustCompile("^chrome-extension://[a-p]{32}/$")

func chromePath() (string, error) {
	for _, name := range []string{"LOCALAPPDATA", "ProgramFiles", "ProgramFiles(x86)"} {
		base := os.Getenv(name)
		if !filepath.IsAbs(base) {
			continue
		}
		p := filepath.Join(base, "Google", "Chrome", "Application", "chrome.exe")
		if f, err := os.Stat(p); err == nil && !f.IsDir() {
			return p, nil
		}
	}
	return "", errors.New("Install Chrome and reconnect the brand.")
}

func readMessage(in io.Reader) (request, error) {
	var size uint32
	var r request
	if err := binary.Read(in, binary.LittleEndian, &size); err != nil {
		return r, err
	}
	if size == 0 || size > 1024*1024 {
		return r, errors.New("invalid request length")
	}
	data := make([]byte, size)
	if _, err := io.ReadFull(in, data); err != nil {
		return r, err
	}
	err := json.Unmarshal(data, &r)
	return r, err
}

func send(out io.Writer, message object) error {
	data, err := json.Marshal(message)
	if err != nil || len(data) > 1024*1024 {
		return errors.New("invalid response")
	}
	if err = binary.Write(out, binary.LittleEndian, uint32(len(data))); err != nil {
		return err
	}
	_, err = out.Write(data)
	return err
}

func main() {
	if len(os.Args) < 2 || !originID.MatchString(os.Args[1]) {
		return
	}
	exe, err := os.Executable()
	if err != nil {
		return
	}
	controls, err := os.ReadFile(filepath.Join(filepath.Dir(exe), "controls.js"))
	if err != nil {
		return
	}
	chrome, err := chromePath()
	if err != nil {
		return
	}
	base := os.Getenv("LOCALAPPDATA")
	if !filepath.IsAbs(base) {
		return
	}
	serve(os.Stdin, os.Stdout, chrome, filepath.Join(base, "Cuesprig", "Sessions"), string(controls))
}

func serve(in io.Reader, out io.Writer, chrome, root, controls string) {
	requests := make(chan request)
	stop := make(chan struct{})
	defer close(stop)
	go func() {
		defer close(requests)
		for {
			r, err := readMessage(in)
			if err != nil {
				return
			}
			select {
			case requests <- r:
			case <-stop:
				return
			}
		}
	}()
	var s *session
	var done <-chan struct{}
	var detached <-chan string
	defer func() {
		if s != nil {
			s.pipe.close()
		}
	}()
	for {
		select {
		case <-done:
			return
		case id := <-detached:
			for platform, t := range s.tabs {
				if t.sessionID == id {
					delete(s.tabs, platform)
					if send(out, object{"closed": platform}) != nil {
						return
					}
				}
			}
			if len(s.tabs) == 0 {
				return
			}
		case r, ok := <-requests:
			if !ok {
				return
			}
			response := object{"id": r.ID}
			if r.Action == "ping" {
				response["result"] = "ready"
			} else {
				value, err := func() (any, error) {
					if !profileID.MatchString(r.Profile) || destinations[r.Platform] == "" {
						return nil, errors.New("Choose a valid brand and platform.")
					}
					if s == nil {
						if r.Action != "open" {
							return nil, errors.New("Open the brand window again.")
						}
						dir := filepath.Join(root, r.Profile)
						if err := os.MkdirAll(dir, 0700); err != nil {
							return nil, errors.New("Could not open the brand folder.")
						}
						p, err := launchChrome(chrome, dir, r.Minimized)
						if err != nil {
							return nil, errors.New("Could not start the brand window. Close any previous window for this brand and retry.")
						}
						s = &session{pipe: p, profile: r.Profile, controls: controls, tabs: map[string]*tab{}}
						done = p.done
						detached = p.detached
					}
					if s.profile != r.Profile {
						return nil, errors.New("Brand session mismatch.")
					}
					return s.handle(r)
				}()
				if err != nil {
					response["error"] = err.Error()
				} else {
					response["result"] = value
				}
			}
			// Wait for Chrome to flush cookies and release the profile lock before
			// telling the calendar that it can open the next platform.
			if s != nil && len(s.tabs) == 0 {
				s.pipe.close()
			}
			if send(out, response) != nil {
				return
			}
			if s == nil || len(s.tabs) == 0 {
				return
			}
		}
	}
}
