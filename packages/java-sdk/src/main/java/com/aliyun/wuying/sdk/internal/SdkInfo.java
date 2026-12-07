package com.aliyun.wuying.sdk.internal;
import com.aliyun.wuying.sdk.internal.protocol.Json;
import com.fasterxml.jackson.databind.node.ObjectNode;
import java.io.*;
import java.net.URL;
import java.nio.file.*;
import java.util.*;
import java.util.jar.*;
/** Version metadata comes from this class's artifact, even when host resources precede it. */
public final class SdkInfo {
    private static final Properties VERSION = metadata();
    private SdkInfo() { }
    private static Properties metadata() {
        Properties result=new Properties();
        try {
            URL location=SdkInfo.class.getProtectionDomain().getCodeSource().getLocation(); if(!location.getProtocol().equals("file")) { return result; } Path file=Paths.get(location.toURI());
            if(Files.isDirectory(file)) { try(InputStream in=Files.newInputStream(file.resolve("wuying-sdk-java.properties"))) { read(result,in); } }
            else { try(JarFile jar=new JarFile(file.toFile())) { JarEntry entry=jar.getJarEntry("wuying-sdk-java.properties"); if(entry!=null) { try(InputStream in=jar.getInputStream(entry)) { read(result,in); } } } }
        } catch(Exception ignored) { result.clear(); } return result;
    }
    private static void read(Properties result,InputStream in) throws IOException { ByteArrayOutputStream bytes=new ByteArrayOutputStream(); byte[] chunk=new byte[512]; int n; while((n=in.read(chunk))!=-1) { if(bytes.size()+n>4096) { throw new IOException(); } bytes.write(chunk,0,n); } result.load(new ByteArrayInputStream(bytes.toByteArray())); }
    private static String value(String key) { String v=VERSION.getProperty(key,"unknown"); return v.matches("[!-~]{1,128}") && !v.contains("${") ? v : "unknown"; }
    public static ObjectNode client(String id) {
        String os=System.getProperty("os.name","unknown").toLowerCase(Locale.ROOT); os=os.contains("mac") ? "darwin" : os.contains("win") ? "windows" : os.contains("linux") ? "linux" : "unknown";
        String arch=System.getProperty("os.arch","unknown"); if(arch.equals("aarch64")) { arch="arm64"; } else if(arch.equals("x86_64")) { arch="amd64"; } if(!arch.matches("[!-~]{1,128}")) { arch="unknown"; }
        return Json.object().put("clientId",id).put("sdkName","wuying-sdk-java").put("sdkVersion",value("version")).put("sdkBuild",value("build")).put("os",os).put("arch",arch);
    }
}
