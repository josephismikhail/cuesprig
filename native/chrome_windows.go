package main

import (
	"bufio"
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"sync"
	"syscall"
	"time"
)

// Each instance owns one browser process. Only that process inherits the
// other ends of these anonymous pipes. Chrome never listens on a network port.
type chromePipe struct {
	process  *os.Process
	done     chan struct{}
	detached chan string
	broken   chan struct{}
	write    chan []byte
	mu       sync.Mutex
	nextID   int
	pending  map[int]chan chromeReply
	stop     sync.Once
}

type chromeReply struct {
	Method string `json:"method"`
	Params struct {
		SessionID string `json:"sessionId"`
	} `json:"params"`
	ID     int            `json:"id"`
	Result map[string]any `json:"result"`
	Error  *struct {
		Message string `json:"message"`
	} `json:"error"`
}

func launchChrome(executable, dataDir string, minimized bool) (*chromePipe, error) {
	if !filepath.IsAbs(executable) || !filepath.IsAbs(dataDir) {
		return nil, errors.New("Chrome and its brand folder must have absolute paths")
	}
	childIn, writer, err := os.Pipe()
	if err != nil {
		return nil, err
	}
	defer childIn.Close()
	reader, childOut, err := os.Pipe()
	if err != nil {
		writer.Close()
		return nil, err
	}
	defer childOut.Close()
	for _, f := range []*os.File{reader, writer} {
		if err := syscall.SetHandleInformation(syscall.Handle(f.Fd()), syscall.HANDLE_FLAG_INHERIT, 0); err != nil {
			reader.Close()
			writer.Close()
			return nil, err
		}
	}
	in, out := syscall.Handle(childIn.Fd()), syscall.Handle(childOut.Fd())
	args := []string{
		"--user-data-dir=" + dataDir, "--remote-debugging-pipe",
		fmt.Sprintf("--remote-debugging-io-pipes=%d,%d", in, out),
		"--no-first-run", "--no-default-browser-check", "--no-startup-window", "--disable-background-mode",
		"--disable-background-networking", "--disable-sync",
		"--disable-default-apps", "--disable-component-extensions-with-background-pages",
		"--disable-features=SpareRendererForSitePerProcess",
	}
	cmd := exec.Command(executable, args...)
	cmd.SysProcAttr = &syscall.SysProcAttr{AdditionalInheritedHandles: []syscall.Handle{in, out}}
	if err := cmd.Start(); err != nil {
		reader.Close()
		writer.Close()
		return nil, err
	}
	p := &chromePipe{
		process: cmd.Process, done: make(chan struct{}), broken: make(chan struct{}),
		detached: make(chan string, 16), write: make(chan []byte), pending: make(map[int]chan chromeReply),
	}
	go func() {
		cmd.Wait()
		close(p.done)
		reader.Close()
		writer.Close()
	}()
	go p.readLoop(reader)
	go func() {
		for {
			select {
			case frame := <-p.write:
				if _, err := writer.Write(frame); err != nil {
					reader.Close()
					return
				}
			case <-p.broken:
				return
			}
		}
	}()
	// Open exactly one window and set its state before displaying it.
	options := map[string]any{"url": "about:blank", "newWindow": true, "background": minimized}
	if minimized {
		options["windowState"] = "minimized"
	}
	if _, err = p.call("Target.createTarget", options, ""); err != nil {
		p.close()
		return nil, err
	}
	return p, nil
}

func (p *chromePipe) readLoop(reader *os.File) {
	defer p.close() // Do not leave a disconnected browser running.
	defer close(p.broken)
	scanner := bufio.NewScanner(reader)
	scanner.Buffer(make([]byte, 32*1024), 16*1024*1024)
	scanner.Split(func(data []byte, atEOF bool) (int, []byte, error) {
		if i := bytes.IndexByte(data, 0); i >= 0 {
			return i + 1, data[:i], nil
		}
		return 0, nil, nil
	})
	for scanner.Scan() {
		var reply chromeReply
		if err := json.Unmarshal(scanner.Bytes(), &reply); err != nil {
			return
		}
		if reply.ID == 0 {
			if reply.Method == "Target.detachedFromTarget" {
				select {
				case p.detached <- reply.Params.SessionID:
				default:
				}
			}
			continue
		}
		p.mu.Lock()
		ch := p.pending[reply.ID]
		p.mu.Unlock()
		if ch != nil {
			ch <- reply
		}
	}
}

func (p *chromePipe) call(method string, params any, sessionID string) (map[string]any, error) {
	p.mu.Lock()
	p.nextID++
	id := p.nextID
	response := make(chan chromeReply, 1)
	p.pending[id] = response
	p.mu.Unlock()
	defer func() {
		p.mu.Lock()
		delete(p.pending, id)
		p.mu.Unlock()
	}()
	request := map[string]any{"id": id, "method": method}
	if params != nil {
		request["params"] = params
	}
	if sessionID != "" {
		request["sessionId"] = sessionID
	}
	data, err := json.Marshal(request)
	if err != nil {
		return nil, err
	}
	timeout := time.NewTimer(15 * time.Second)
	defer timeout.Stop()
	send := p.write
	frame := append(data, 0)
	for {
		select {
		case send <- frame:
			send = nil
		case reply := <-response:
			if reply.Error != nil {
				return nil, fmt.Errorf("Chrome: %s", reply.Error.Message)
			}
			return reply.Result, nil
		case <-p.broken:
			return nil, errors.New("the brand's Chrome connection closed")
		case <-p.done:
			return nil, errors.New("the brand's Chrome window closed")
		case <-timeout.C:
			return nil, errors.New("Chrome did not respond in time")
		}
	}
}

func (p *chromePipe) close() {
	p.stop.Do(func() {
		go p.call("Browser.close", nil, "")
		select {
		case <-p.done:
		case <-time.After(5 * time.Second):
			p.process.Kill()
			select {
			case <-p.done:
			case <-time.After(2 * time.Second):
			}
		}
	})
}
