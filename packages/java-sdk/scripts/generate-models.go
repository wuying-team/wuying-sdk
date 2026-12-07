// Development-only DTO generator. Runtime/build does not depend on Go.
package main

import (
	"bytes"
	"fmt"
	"go/ast"
	"go/parser"
	"go/token"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"strconv"
	"strings"
)

const baseline = "4d52a1af8010507a829f3817c0b43c37fdd97a6e"
const output = "src/main/java/com/aliyun/wuying/sdk/model"

var aliases = map[string]ast.Expr{}
var structs = map[string]*ast.StructType{}
// Retired customer DTOs must not be restored from the frozen Go baseline.
var skip = map[string]bool{"IMGroupFileRequest": true, "IMGroupAttachmentResult": true, "Product": true, "ProductCatalog": true, "ProductPage": true, "SubscriptionListener": true, "BusinessError": true, "MessageStream": true}

func lower(s string) string {
	if strings.Contains(s, "_") {
		words := strings.Split(s, "_")
		s = words[0]
		for _, word := range words[1:] {
			if word != "" {
				s += strings.ToUpper(word[:1]) + word[1:]
			}
		}
	}
	for _, pair := range [][2]string{{"IDs", "Ids"}, {"ID", "Id"}, {"URL", "Url"}, {"URI", "Uri"}, {"CPU", "Cpu"}, {"OS", "Os"}, {"IP", "Ip"}} {
		s = strings.ReplaceAll(s, pair[0], pair[1])
	}
	if s != "" {
		s = strings.ToLower(s[:1]) + s[1:]
	}
	if s == "default" || s == "package" || s == "transient" || s == "native" || s == "public" {
		s += "Value"
	}
	return s
}
func typ(e ast.Expr) string {
	switch v := e.(type) {
	case *ast.Ident:
		if a, ok := aliases[v.Name]; ok {
			return typ(a)
		}
		switch v.Name {
		case "string", "Int64":
			return "String"
		case "bool":
			return "Boolean"
		case "int", "int32", "uint32":
			return "Integer"
		case "int64":
			return "Long"
		case "uint64":
			return "java.math.BigInteger"
		case "float64", "float32":
			return "Double"
		case "any", "error":
			return "Object"
		case "byte":
			return "Byte"
		}
		return v.Name
	case *ast.StarExpr:
		return typ(v.X)
	case *ast.ArrayType:
		if id, ok := v.Elt.(*ast.Ident); ok && id.Name == "byte" {
			return "byte[]"
		}
		return "java.util.List<" + typ(v.Elt) + ">"
	case *ast.MapType:
		return "java.util.Map<" + typ(v.Key) + ", " + typ(v.Value) + ">"
	case *ast.IndexExpr:
		return typ(v.X) + "<" + typ(v.Index) + ">"
	case *ast.SelectorExpr:
		switch v.Sel.Name {
		case "RawMessage":
			return "Object"
		case "Number":
			return "java.math.BigInteger"
		case "Time", "Duration":
			return "String"
		}
		return v.Sel.Name
	case *ast.InterfaceType:
		return "Object"
	}
	return "Object"
}
func fields(s *ast.StructType, nested *bytes.Buffer) (string, string) {
	var b bytes.Buffer
	parent := ""
	for _, f := range s.Fields.List {
		if len(f.Names) == 0 {
			if parent == "" { parent = typ(f.Type) } else if embedded, ok := structs[typ(f.Type)]; ok { body, _ := fields(embedded, nested); b.WriteString(body) }
			continue
		}
		for _, name := range f.Names {
			if !name.IsExported() {
				continue
			}
			if _, ok := f.Type.(*ast.FuncType); ok {
				continue
			}
			key := name.Name
			ignore := false
			omit := false
			if f.Tag != nil {
				t, _ := strconv.Unquote(f.Tag.Value)
				j := reflect.StructTag(t).Get("json")
				omit = strings.Contains(j, ",omitempty")
				if j != "" {
					key = strings.Split(j, ",")[0]
				}
				ignore = key == "-"
				if ignore {
					key = name.Name
				}
			}
			jt := typ(f.Type)
			if omit {
				include := "NON_EMPTY"
				if _, pointer := f.Type.(*ast.StarExpr); pointer {
					include = "NON_NULL"
				} else if jt == "Boolean" || jt == "Integer" || jt == "Long" || jt == "Double" {
					include = "NON_DEFAULT"
				}
				fmt.Fprintf(&b, "    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.%s)\n", include)
			}
			if anon, ok := f.Type.(*ast.StructType); ok {
				jt = name.Name + "Value"
				body, _ := fields(anon, nested)
				fmt.Fprintf(nested, "    @com.fasterxml.jackson.annotation.JsonIgnoreProperties(ignoreUnknown=true)\n    public static class %s {\n%s    }\n", jt, body)
			}
			if ignore {
				fmt.Fprintln(&b, "    @com.fasterxml.jackson.annotation.JsonIgnore")
			} else {
				fmt.Fprintf(&b, "    @com.fasterxml.jackson.annotation.JsonProperty(%q)\n", key)
				fmt.Fprintf(&b, "    @com.fasterxml.jackson.annotation.JsonAlias({%q, %q})\n", name.Name, strings.ToUpper(key[:1])+key[1:])
			}
			init := ""
			if _, pointer := f.Type.(*ast.StarExpr); !pointer {
				switch {
				case jt == "String":
					init = " = \"\""
				case jt == "Boolean":
					init = " = false"
				case jt == "Integer":
					init = " = 0"
				case jt == "Long":
					init = " = 0L"
				case jt == "Double":
					init = " = 0.0"
				case strings.HasPrefix(jt, "java.util.List<"):
					init = " = new java.util.ArrayList<>()"
				case strings.HasPrefix(jt, "java.util.Map<"):
					init = " = new java.util.LinkedHashMap<>()"
				case jt == "java.math.BigInteger":
					init = " = java.math.BigInteger.ZERO"
				case jt == "byte[]":
					init = " = new byte[0]"
				}
			}
			if _, pointer := f.Type.(*ast.StarExpr); !pointer {
				switch jt {
				case "Boolean":
					jt = "boolean"
				case "Integer":
					jt = "int"
				case "Long":
					jt = "long"
				case "Double":
					jt = "double"
				}
			}
			fmt.Fprintf(&b, "    public %s %s%s;\n", jt, lower(key), init)
		}
	}
	return b.String(), parent
}
func main() {
	root := "../go-sdk"
	files, _ := filepath.Glob(root + "/model/*.go")
	files = append(files, root+"/manager/types.go")
	types := map[string]*ast.TypeSpec{}
	origins := map[string]string{}
	for _, file := range files {
		if strings.HasSuffix(file, "_test.go") || strings.HasSuffix(file, "errors.go") || strings.HasSuffix(file, "credential.go") {
			continue
		}
		raw, _ := os.ReadFile(file)
		frozen, e := exec.Command("git", "-C", root, "show", baseline+":wuying-sdk-go/"+filepath.Base(filepath.Dir(file))+"/"+filepath.Base(file)).Output()
		if e != nil || !bytes.Equal(raw, frozen) {
			panic("modified reference")
		}
		tree, e := parser.ParseFile(token.NewFileSet(), file, raw, 0)
		if e != nil {
			panic(e)
		}
		for _, d := range tree.Decls {
			if g, ok := d.(*ast.GenDecl); ok {
				for _, sp := range g.Specs {
					if t, ok := sp.(*ast.TypeSpec); ok && t.Name.IsExported() {
						if _, exists := types[t.Name.Name]; exists && filepath.Base(filepath.Dir(file)) != "manager" {
							continue
						}
						types[t.Name.Name] = t
						origins[t.Name.Name] = filepath.Base(filepath.Dir(file)) + "/" + filepath.Base(file)
						if _, ok := t.Type.(*ast.Ident); ok {
							aliases[t.Name.Name] = t.Type
						}
					}
				}
			}
		}
	}
	os.MkdirAll(output, 0755)
	for name, t := range types { if body, ok := t.Type.(*ast.StructType); ok { structs[name] = body } }
	count := 0
	for name, t := range types {
		if skip[name] {
			continue
		}
		s, ok := t.Type.(*ast.StructType)
		if !ok {
			continue
		}
		var nested bytes.Buffer
		body, parent := fields(s, &nested)
		generic := ""
		if t.TypeParams != nil {
			generic = "<T>"
		}
		extend := ""
		if parent != "" {
			extend = " extends " + parent
		}
		content := fmt.Sprintf("package com.aliyun.wuying.sdk.model;\n\n// DTO fields from frozen Go %s at %s.\n// Regenerate using scripts/generate-models.go; business behavior lives in managers.\n@com.fasterxml.jackson.annotation.JsonIgnoreProperties(ignoreUnknown=true)\npublic class %s%s%s {\n%s%s}\n", origins[name], baseline, name, generic, extend, body, nested.String())
		if e := os.WriteFile(output+"/"+name+".java", []byte(content), 0644); e != nil {
			panic(e)
		}
		count++
	}
	fmt.Println("Generated DTO classes:", count)
}
