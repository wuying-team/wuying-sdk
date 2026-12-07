package model

import (
	"bytes"
	"encoding/json"
)

// SetText preserves explicit empty reasoning content across JSON/native boundaries.
func (p *ProcessPayload) SetText(v string) { p.Text = v; p.textPresent = true }
func (p ProcessPayload) MarshalJSON() ([]byte, error) {
	type plain ProcessPayload
	if p.Kind == "progress_text" {
		blocks := p.Blocks
		if blocks == nil {
			blocks = []Block{}
		}
		return json.Marshal(struct {
			plain
			Blocks []Block `json:"blocks"`
		}{plain(p), blocks})
	}
	if p.textPresent {
		return json.Marshal(struct {
			plain
			Text string `json:"text"`
		}{plain(p), p.Text})
	}
	return json.Marshal(plain(p))
}
func (p *ProcessPayload) UnmarshalJSON(raw []byte) error {
	type plain ProcessPayload
	var v plain
	d := json.NewDecoder(bytes.NewReader(raw))
	d.UseNumber()
	if e := d.Decode(&v); e != nil {
		return e
	}
	var fields map[string]json.RawMessage
	if e := json.Unmarshal(raw, &fields); e != nil {
		return e
	}
	*p = ProcessPayload(v)
	_, p.textPresent = fields["text"]
	return nil
}
