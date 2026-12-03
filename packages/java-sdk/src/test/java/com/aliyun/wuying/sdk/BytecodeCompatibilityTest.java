package com.aliyun.wuying.sdk;

import java.io.DataInputStream;
import java.io.File;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.Paths;
import java.util.Enumeration;
import java.util.jar.JarEntry;
import java.util.jar.JarFile;
import java.util.stream.Stream;
import org.junit.jupiter.api.Test;
import static org.junit.jupiter.api.Assertions.*;

/** Checks the Java 8 effective base entries, including transitive runtime dependencies. */
class BytecodeCompatibilityTest {
    @Test void allSdkAndRuntimeDependencyClassesUseJava8Bytecode() throws Exception {
        Path project = Paths.get(System.getProperty("wuying.projectDir"));
        try (Stream<Path> classes = Files.walk(project.resolve("target/classes"))) {
            classes.filter(p -> p.toString().endsWith(".class")).forEach(p -> {
                try (InputStream in = Files.newInputStream(p)) { check(in, p.toString(), 52, 52); }
                catch (IOException e) { throw new AssertionError(e); }
            });
        }
        String classpath = new String(Files.readAllBytes(project.resolve("target/runtime-classpath.txt")), StandardCharsets.UTF_8).trim();
        assertFalse(classpath.isEmpty(), "Runtime dependency classpath must not be empty");
        int checked = 0;
        for (String file : classpath.split(java.util.regex.Pattern.quote(File.pathSeparator))) {
            try (JarFile jar = new JarFile(file)) {
                for (Enumeration<JarEntry> entries = jar.entries(); entries.hasMoreElements();) {
                    JarEntry entry = entries.nextElement();
                    String name = entry.getName();
                    // Java 8 does not load MR entries or module descriptors as runtime classes.
                    if (!name.endsWith(".class") || name.startsWith("META-INF/versions/") || name.equals("module-info.class")) { continue; }
                    try (InputStream in = jar.getInputStream(entry)) { check(in, file + "!" + name, 45, 52); }
                    checked++;
                }
            }
        }
        assertTrue(checked > 100, "Must inspect actual dependencies, not just SDK entrypoints");
    }

    private static void check(InputStream input, String label, int minimum, int maximum) throws IOException {
        DataInputStream in = new DataInputStream(input);
        assertEquals(0xCAFEBABE, in.readInt(), label);
        in.readUnsignedShort();
        int major = in.readUnsignedShort();
        assertTrue(major >= minimum && major <= maximum, label + " has unsupported class version " + major);
    }
}
