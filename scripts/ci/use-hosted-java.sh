#!/usr/bin/env bash
set -euo pipefail
: "${GITHUB_ENV:?}" "${GITHUB_PATH:?}"

# Ubuntu 24.04 supplies both Temurin JDKs. Missing tools fail instead of downloading.
homes=("${JAVA_HOME_8_X64:?Missing hosted JDK 8}" "${JAVA_HOME_11_X64:?Missing hosted JDK 11}")
majors=(8 11)
for index in 0 1; do
  home="${homes[$index]}"
  major="${majors[$index]}"
  [[ "$home" != *$'\n'* && "$home" != *$'\r'* ]] || { echo "Invalid hosted JDK path" >&2; exit 1; }
  test -x "$home/bin/java" && test -x "$home/bin/javac" || { echo "Hosted JDK $major is incomplete" >&2; exit 1; }
  if ! java_version="$("$home/bin/java" -version 2>&1)"; then
    echo "Hosted JDK $major java -version failed" >&2; exit 1
  fi
  if ! javac_version="$("$home/bin/javac" -version 2>&1)"; then
    echo "Hosted JDK $major javac -version failed" >&2; exit 1
  fi
  printf 'Hosted JDK %s: %s\n%s\n' "$major" "$java_version" "$javac_version"
  expected="$major"
  if [[ "$major" = 8 ]]; then expected='1\.8'; fi
  if ! grep -Eq "version \"$expected\." <<< "$java_version" || ! grep -Eq "^javac $expected\." <<< "$javac_version"; then
    echo "Hosted JDK $major has an unexpected runtime/compiler major version" >&2; exit 1
  fi
done

# Publish paths only after both complete JDKs have passed validation.
printf 'WY_JDK8_HOME=%s\nWY_JDK11_HOME=%s\nJAVA_HOME=%s\n' \
  "${homes[0]}" "${homes[1]}" "${homes[1]}" >> "${GITHUB_ENV:?}"
printf '%s/bin\n' "${homes[1]}" >> "${GITHUB_PATH:?}"
