package main

import (
	"bytes"
	"encoding/binary"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"
)

func TestFramingAndProfileBoundary(t *testing.T) {
	for _, p := range []string{"default", "..", "C:/Users", "../a", "", strings.Repeat("a", 36)} {
		if profileID.MatchString(p) {
			t.Fatal("accepted path as a profile", p)
		}
	}
	var input, output bytes.Buffer
	binary.Write(&input, binary.LittleEndian, uint32(2<<20))
	if _, err := readMessage(&input); err == nil {
		t.Fatal("accepted oversized message")
	}
	send(&input, object{"id": 1, "action": "open", "profile": "..", "platform": "youtube"})
	serve(&input, &output, "", t.TempDir(), "")
	var size uint32
	binary.Read(&output, binary.LittleEndian, &size)
	var data object
	if json.Unmarshal(output.Bytes(), &data) != nil || data["error"] == nil || size != uint32(output.Len()) {
		t.Fatal("invalid request was not rejected")
	}
}

func TestIsolatedEditor(t *testing.T) {
	if os.Getenv("CUESPRIG_TEST_CHROME") == "" {
		t.Skip("set CUESPRIG_TEST_CHROME and run npm run build for the local editor test")
	}
	code, err := os.ReadFile("../dist/cuesprig/native/controls.js")
	if err != nil {
		t.Fatal(err)
	}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/html")
		w.Write([]byte(`<a data-e2e="nav-profile" href="/@first"></a><input type="file" accept="video/*"><div data-e2e="caption-input" contenteditable="true"></div>`))
	}))
	defer server.Close()
	old := destinations["tiktok"]
	destinations["tiktok"] = server.URL + "/"
	defer func() { destinations["tiktok"] = old }()
	p, err := launchChrome(os.Getenv("CUESPRIG_TEST_CHROME"), t.TempDir(), true)
	if err != nil {
		t.Fatal(err)
	}
	defer p.close()
	s := session{pipe: p, controls: strings.ReplaceAll(string(code), "www.tiktok.com", "127.0.0.1"), tabs: map[string]*tab{}}
	r := request{Action: "open", Platform: "tiktok", Minimized: true, Upload: true}
	if _, err = s.handle(r); err != nil {
		t.Fatal(err)
	}
	target := s.tabs[r.Platform].sessionID
	eval := func(expr string) any {
		v, err := p.call("Runtime.evaluate", object{"expression": expr, "returnByValue": true, "awaitPromise": true}, target)
		if err != nil || v["exceptionDetails"] != nil {
			t.Fatal("test page failed", err, v)
		}
		return v["result"].(object)["value"]
	}
	r.Action = "check"
	for until := time.Now().Add(time.Second * 6); ; {
		v, err := s.handle(r)
		if a, ok := v.(object); ok && a["id"] == "first" {
			break
		}
		if time.Now().After(until) {
			t.Fatal("could not detect fixture", err, v)
		}
		time.Sleep(time.Millisecond * 50)
	}
	if eval("typeof globalThis.cuesprigDetectAccount") != "undefined" {
		t.Fatal("page could see private controls")
	}
	r.AccountID = "first"
	r.Chunk = "dmlkZW8="
	r.Name = "clip.mp4"
	r.Type = "video/mp4"
	step := func(action string) {
		r.Action = action
		if result, err := s.handle(r); err != nil || result != true {
			t.Fatal(action, result, err)
		}
	}
	step("begin")
	step("chunk")
	eval("document.querySelector('a').href='/@second'")
	r.Action = "finish"
	if _, err = s.handle(r); err == nil || eval("document.querySelector('input').files.length") != float64(0) {
		t.Fatal("wrong account received a video")
	}
	r.AccountID = "second"
	step("begin")
	step("chunk")
	step("finish")
	if eval("document.querySelector('input').files[0].text()") != "video" {
		t.Fatal("incorrect file bytes")
	}
	r.Description = "hello"
	r.Action = "fill"
	if _, err = s.handle(r); err != nil || eval("document.querySelector('div').textContent") != "hello" {
		t.Fatal("wrong caption", err)
	}
}
