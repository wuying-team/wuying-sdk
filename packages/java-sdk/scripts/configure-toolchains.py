#!/usr/bin/env python3
"""Write ignored, project-local toolchains. Never changes the user's Maven settings."""
import os
from pathlib import Path
import subprocess
import xml.etree.ElementTree as ET

suffix = ".exe" if os.name == "nt" else ""
root = ET.Element("toolchains")
for version in ("8", "11"):
    value = os.environ.get("WY_JDK" + version + "_HOME")
    if not value:
        raise SystemExit("Set WY_JDK" + version + "_HOME to a JDK " + version + " installation")
    home = Path(value).resolve()
    output = subprocess.check_output([str(home / "bin" / ("java" + suffix)), "-version"], stderr=subprocess.STDOUT).decode()
    actual = 'version "1.8.' if version == "8" else 'version "11.'
    if actual not in output or not (home / "bin" / ("javac" + suffix)).is_file():
        raise SystemExit("Invalid JDK " + version + " toolchain")
    item = ET.SubElement(root, "toolchain")
    ET.SubElement(item, "type").text = "jdk"
    ET.SubElement(ET.SubElement(item, "provides"), "version").text = version
    ET.SubElement(ET.SubElement(item, "configuration"), "jdkHome").text = str(home)
destination = Path(__file__).resolve().parent.parent / ".toolchains.xml"
ET.ElementTree(root).write(str(destination), encoding="UTF-8", xml_declaration=True)
print("Configured project-local JDK 8 and 11 toolchains")
