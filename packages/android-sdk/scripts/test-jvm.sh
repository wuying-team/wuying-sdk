#!/usr/bin/env bash
set -euo pipefail
android_root="$(cd "$(dirname "$0")/.." && pwd)"
repo_root="$(dirname "$android_root")"
cache="$android_root/.tools/jvm-tests"
mkdir -p "$cache/jars" "$cache/classes"
fetch() { [[ -f "$cache/jars/$1" ]] || curl --fail --location --silent --show-error "$2" -o "$cache/jars/$1"; }
fetch json.jar https://repo.maven.apache.org/maven2/org/json/json/20240303/json-20240303.jar
fetch junit.jar https://repo.maven.apache.org/maven2/junit/junit/4.13.2/junit-4.13.2.jar
fetch hamcrest.jar https://repo.maven.apache.org/maven2/org/hamcrest/hamcrest-core/1.3/hamcrest-core-1.3.jar
fetch android.jar https://repo.maven.apache.org/maven2/com/google/android/android/4.1.1.4/android-4.1.1.4.jar
"$repo_root/go-sdk/scripts/mobile.sh" check "$cache/generated"
mobile_module="$(cd "$repo_root/go-sdk/tools/mobile" && GOWORK=off go list -m -f '{{.Dir}}' golang.org/x/mobile)"
cp "$mobile_module/bind/java/Seq.java" "$cache/generated/java/go/Seq.java"
find "$cache/generated/java" "$android_root/sdk/src/main/java" "$android_root/sdk/src/test/java" "$android_root/examples" -name '*.java' > "$cache/sources.txt"
javac -encoding UTF-8 -source 8 -target 8 -cp "$cache/jars/*" -d "$cache/classes" @"$cache/sources.txt"
java -cp "$cache/classes:$cache/jars/*" org.junit.runner.JUnitCore com.aliyun.wuying.sdk.ClientTest
