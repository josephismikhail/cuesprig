package main

import (
	"encoding/json"
	"errors"
	"strings"
)

var destinations = map[string]string{
	"instagram": "https://www.instagram.com/",
	"youtube":   "https://studio.youtube.com/",
	"tiktok":    "https://www.tiktok.com/",
}

type tab struct {
	targetID, sessionID string
	uploading           string
	context             float64
}
type session struct {
	pipe              *chromePipe
	profile, controls string
	tabs              map[string]*tab
}

func (s *session) open(r request) (*tab, error) {
	if t := s.tabs[r.Platform]; t != nil {
		return t, nil
	}
	var target string
	first := len(s.tabs) == 0
	if first {
		targets, err := s.pipe.call("Target.getTargets", object{}, "")
		if err != nil {
			return nil, err
		}
		items, _ := targets["targetInfos"].([]any)
		for _, item := range items {
			info, _ := item.(object)
			if info["type"] == "page" && info["url"] == "about:blank" {
				target, _ = info["targetId"].(string)
				break
			}
		}
	}
	if target == "" {
		options := object{"url": "about:blank", "background": r.Minimized}
		if first {
			options["newWindow"] = true
			if r.Minimized {
				options["windowState"] = "minimized"
			}
		}
		result, err := s.pipe.call("Target.createTarget", options, "")
		if err != nil {
			return nil, err
		}
		target, _ = result["targetId"].(string)
	}
	if target == "" {
		return nil, errors.New("Chrome did not open a brand window.")
	}
	attached, err := s.pipe.call("Target.attachToTarget", object{"targetId": target, "flatten": true}, "")
	if err != nil {
		return nil, err
	}
	id, _ := attached["sessionId"].(string)
	if id == "" {
		return nil, errors.New("Could not attach to the brand window.")
	}
	url := destinations[r.Platform]
	if r.Platform == "tiktok" && r.Upload {
		url += "tiktokstudio/upload"
	}
	_, err = s.pipe.call("Page.navigate", object{"url": url}, id)
	if err != nil {
		return nil, err
	}
	t := &tab{targetID: target, sessionID: id}
	s.tabs[r.Platform] = t
	return t, nil
}

func (s *session) focus(t *tab) error {
	result, err := s.pipe.call("Browser.getWindowForTarget", object{"targetId": t.targetID}, "")
	if err != nil {
		return err
	}
	if bounds, _ := result["bounds"].(object); bounds["windowState"] == "minimized" {
		if _, err = s.pipe.call("Browser.setWindowBounds", object{"windowId": result["windowId"], "bounds": object{"windowState": "normal"}}, ""); err != nil {
			return err
		}
	}
	_, err = s.pipe.call("Page.bringToFront", object{}, t.sessionID)
	return err
}

// Resolve only the top frame of our own tab. The execution world is separate
// from site JavaScript. Every command checks the origin again inside that world.
func (s *session) world(t *tab, platform string) (float64, error) {
	info, err := s.pipe.call("Page.getFrameTree", object{}, t.sessionID)
	if err != nil {
		return 0, err
	}
	tree, _ := info["frameTree"].(object)
	frame, _ := tree["frame"].(object)
	url, _ := frame["url"].(string)
	if !strings.HasPrefix(url, destinations[platform]) {
		return 0, errors.New("Finish signing in in the brand window, then check again.")
	}
	world, err := s.pipe.call("Page.createIsolatedWorld", object{"frameId": frame["id"], "worldName": "cuesprig"}, t.sessionID)
	if err != nil {
		return 0, err
	}
	id, _ := world["executionContextId"].(float64)
	if id == 0 {
		return 0, errors.New("Open the platform in the brand window again.")
	}
	return id, nil
}

func (s *session) handle(r request) (any, error) {
	if r.Action == "open" {
		t, err := s.open(r)
		if err != nil {
			return nil, err
		}
		if !r.Minimized {
			err = s.focus(t)
		}
		return true, err
	}
	t := s.tabs[r.Platform]
	if t == nil {
		return nil, errors.New("Open the brand window first.")
	}
	switch r.Action {
	case "focus":
		return true, s.focus(t)
	case "close":
		if len(s.tabs) > 1 {
			if _, err := s.pipe.call("Target.closeTarget", object{"targetId": t.targetID}, ""); err != nil {
				return nil, err
			}
		}
		delete(s.tabs, r.Platform)
		return true, nil
	case "check", "begin", "fill":
		ctx, err := s.world(t, r.Platform)
		if err != nil {
			return nil, err
		}
		t.context = ctx
		t.uploading = ""
	case "chunk", "finish", "cancel":
		if r.AccountID == "" || t.uploading != r.AccountID {
			return nil, errors.New("Start a new video transfer.")
		}
		if r.Action != "chunk" {
			t.uploading = ""
		}
	default:
		return nil, errors.New("Unknown session operation.")
	}
	if r.Action != "check" && r.AccountID == "" {
		return nil, errors.New("Connect this account first.")
	}
	args, _ := json.Marshal(object{"action": r.Action, "origin": strings.TrimSuffix(destinations[r.Platform], "/"), "platform": r.Platform, "accountId": r.AccountID, "name": r.Name, "type": r.Type, "title": r.Title, "description": r.Description, "chunk": r.Chunk})
	// Only the fixed, packaged editor controls run. No caller-provided URLs,
	// filesystem paths, scripts or debugging commands cross this interface.
	code := s.controls
	if r.Action == "chunk" {
		code = "globalThis.cuesprigControl"
	}
	value, err := s.pipe.call("Runtime.evaluate", object{"expression": "(" + code + ")(" + string(args) + ")", "contextId": t.context, "returnByValue": true}, t.sessionID)
	if err != nil || value["exceptionDetails"] != nil {
		return nil, errors.New("The platform page changed. Check the account and try again.")
	}
	result, _ := value["result"].(object)
	data, _ := result["value"].(object)
	if reason, ok := data["error"].(string); ok {
		return nil, errors.New(reason)
	}
	if data["ok"] != true {
		return nil, errors.New("Unable to verify the platform page.")
	}
	if r.Action == "begin" && data["value"] == true {
		t.uploading = r.AccountID
	}
	return data["value"], nil
}
