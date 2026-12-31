package main

import (
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func testBrowser(t *testing.T, profile string) (*chromePipe, string) {
	t.Helper()
	browser, err := launchChrome(os.Getenv("CUESPRIG_TEST_CHROME"), profile, true)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(browser.close)
	pages, err := browser.call("Target.getTargets", nil, "")
	if err != nil {
		t.Fatal(err)
	}
	var id string
	for _, item := range pages["targetInfos"].([]any) {
		page := item.(map[string]any)
		if page["type"] == "page" && page["url"] == "about:blank" {
			id = page["targetId"].(string)
		}
	}
	if id == "" {
		t.Fatalf("no blank target in %v", pages)
	}
	window, err := browser.call("Browser.getWindowForTarget", map[string]any{"targetId": id}, "")
	if err != nil || window["bounds"].(map[string]any)["windowState"] != "minimized" {
		t.Fatalf("expected minimized window, got %v, %v", window, err)
	}
	attached, err := browser.call("Target.attachToTarget", map[string]any{"targetId": id, "flatten": true}, "")
	if err != nil {
		t.Fatal(err)
	}
	return browser, attached["sessionId"].(string)
}

func TestIsolatedPersistentProfiles(t *testing.T) {
	if os.Getenv("CUESPRIG_TEST_CHROME") == "" {
		t.Skip("set CUESPRIG_TEST_CHROME to the path of a local Chrome or Chromium executable")
	}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/html")
		w.Write([]byte("<title>Session fixture</title>"))
	}))
	defer server.Close()
	first := filepath.Join(t.TempDir(), "first brand")
	second := filepath.Join(t.TempDir(), "second brand")
	check := func(profile, expected string) *chromePipe {
		browser, session := testBrowser(t, profile)
		_, err := browser.call("Page.navigate", map[string]any{"url": server.URL}, session)
		if err != nil {
			t.Fatal(err)
		}
		for deadline := time.Now().Add(5 * time.Second); ; {
			result, err := browser.call("Runtime.evaluate", map[string]any{
				"expression": `document.title === 'Session fixture' ? localStorage.getItem('marker') || 'empty' : 'loading'`,
			}, session)
			if err == nil {
				value := result["result"].(map[string]any)["value"]
				if value != "loading" && value != expected {
					t.Fatalf("expected stored value %v, got %v", expected, value)
				}
				if value == expected {
					break
				}
			}
			if time.Now().After(deadline) {
				t.Fatalf("fixture did not load: %v", err)
			}
			time.Sleep(50 * time.Millisecond)
		}
		if _, err = browser.call("Runtime.evaluate", map[string]any{"expression": "localStorage.setItem('marker','saved')"}, session); err != nil {
			t.Fatal(err)
		}
		if _, err = browser.call("Target.detachFromTarget", map[string]any{"sessionId": session}, ""); err != nil {
			t.Fatal(err)
		}
		select {
		case id := <-browser.detached:
			if id != session {
				t.Fatal("incorrect session closed")
			}
		case <-time.After(time.Second):
			t.Fatal("missing session detach event")
		}
		if _, err = os.Stat(filepath.Join(profile, "DevToolsActivePort")); !os.IsNotExist(err) {
			t.Fatal("unexpected debugging port")
		}
		return browser
	}
	a := check(first, "empty")
	b := check(second, "empty")
	a.close()
	if _, err := a.call("Browser.getVersion", nil, ""); err == nil {
		t.Fatal("closed browser accepted command")
	}
	if _, err := b.call("Browser.getVersion", nil, ""); err != nil {
		t.Fatal("closing one brand disrupted another:", err)
	}
	b.close()
	check(first, "saved").close()
}

func TestClosingLastBrandWindowExits(t *testing.T) {
	if os.Getenv("CUESPRIG_TEST_CHROME") == "" {
		t.Skip("set CUESPRIG_TEST_CHROME to the path of a local Chrome or Chromium executable")
	}
	browser, session := testBrowser(t, t.TempDir())
	if _, err := browser.call("Page.close", nil, session); err != nil {
		t.Fatal(err)
	}
	// The host closes this Chrome instance after its last managed tab detaches.
	select {
	case id := <-browser.detached:
		if id != session {
			t.Fatal("unexpected session detached")
		}
		browser.close()
	case <-browser.done:
	case <-time.After(3 * time.Second):
		t.Fatal("the host received no notification of the last tab closing")
	}
	select {
	case <-browser.done:
	case <-time.After(5 * time.Second):
		t.Fatal("Chrome remained running after the last window closed")
	}
}
