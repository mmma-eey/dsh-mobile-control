package mobilebridge

import (
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestConnectRejectsOtherDestinations(t *testing.T) {
	c := Connection{address: "dsh.example.ts.net:443"}
	tests := []struct {
		method string
		target string
		want   int
	}{
		{http.MethodGet, "https://dsh.example.ts.net/", http.StatusMethodNotAllowed},
		{http.MethodConnect, "other.example.ts.net:443", http.StatusForbidden},
		{http.MethodConnect, "dsh.example.ts.net:80", http.StatusForbidden},
		{http.MethodConnect, "127.0.0.1:4176", http.StatusForbidden},
	}
	for _, test := range tests {
		recorder := httptest.NewRecorder()
		c.connect(recorder, httptest.NewRequest(test.method, test.target, nil))
		if recorder.Code != test.want {
			t.Errorf("%s %s: status %d, want %d", test.method, test.target, recorder.Code, test.want)
		}
	}
}
