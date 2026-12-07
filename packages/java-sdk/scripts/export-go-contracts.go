// Command export-go-contracts records the public Go reference surface for Java review.
// It is development tooling only and is never needed to build or run the Java JAR.
package main

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"flag"
	"go/ast"
	"go/parser"
	"go/printer"
	"go/token"
	"os"
	"os/exec"
	"path/filepath"
	"sort"
	"strings"
)

type entry struct {
	Kind      string `json:"kind"`
	Name      string `json:"name"`
	Receiver  string `json:"receiver,omitempty"`
	Signature string `json:"signature"`
	Source    string `json:"source"`
	Line      int    `json:"line"`
	SHA256    string `json:"sourceSha256"`
	Status    string `json:"javaStatus"`
}

func main() {
	root := flag.String("root", "../go-sdk", "Go reference module root")
	baseline := flag.String("baseline", "", "exact frozen commit SHA")
	flag.Parse()
	if len(*baseline) != 40 {
		panic("exact baseline SHA is required")
	}
	head, err := exec.Command("git", "-C", *root, "rev-parse", "HEAD").Output()
	if err != nil || strings.TrimSpace(string(head)) != *baseline {
		panic("Go reference HEAD must match the frozen baseline")
	}
	fs := token.NewFileSet()
	print := func(n ast.Node) string { var b bytes.Buffer; _ = printer.Fprint(&b, fs, n); return b.String() }
	var entries []entry
	for _, pkg := range []string{".", "manager", "model", "config", "transport/agmessage"} {
		files, err := filepath.Glob(filepath.Join(*root, pkg, "*.go"))
		if err != nil {
			panic(err)
		}
		for _, file := range files {
			if strings.HasSuffix(file, "_test.go") {
				continue
			}
			data, err := os.ReadFile(file)
			if err != nil {
				panic(err)
			}
			reference, err := exec.Command("git", "-C", *root, "show", *baseline+":"+filepath.ToSlash(filepath.Join("wuying-sdk-go", pkg, filepath.Base(file)))).Output()
			if err != nil || !bytes.Equal(reference, data) {
				panic("Go reference file differs from frozen commit: " + file)
			}
			sum := sha256.Sum256(data)
			parsed, err := parser.ParseFile(fs, file, data, 0)
			if err != nil {
				panic(err)
			}
			source, _ := filepath.Rel(*root, file)
			add := func(kind, name, receiver, signature string, pos token.Pos) {
				entries = append(entries, entry{kind, name, receiver, signature, filepath.ToSlash(source), fs.Position(pos).Line, hex.EncodeToString(sum[:]), "planned"})
			}
			for _, declaration := range parsed.Decls {
				switch d := declaration.(type) {
				case *ast.FuncDecl:
					if !d.Name.IsExported() {
						continue
					}
					receiver := ""
					if d.Recv != nil {
						receiver = print(d.Recv.List[0].Type)
					}
					add("function", d.Name.Name, receiver, print(d.Type), d.Pos())
				case *ast.GenDecl:
					for _, spec := range d.Specs {
						if t, ok := spec.(*ast.TypeSpec); ok && t.Name.IsExported() {
							add("type", t.Name.Name, "", print(t.Type), t.Pos())
						}
					}
				}
			}
		}
	}
	sort.Slice(entries, func(i, j int) bool {
		a, b := entries[i], entries[j]
		if a.Source != b.Source {
			return a.Source < b.Source
		}
		return a.Line < b.Line
	})
	encoder := json.NewEncoder(os.Stdout)
	encoder.SetIndent("", "  ")
	if err := encoder.Encode(struct {
		Baseline string  `json:"baseline"`
		Entries  []entry `json:"entries"`
	}{*baseline, entries}); err != nil {
		panic(err)
	}
}
