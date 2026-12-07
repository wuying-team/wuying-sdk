plugins { id("com.android.library") }
android {
    namespace = "com.aliyun.wuying.sdk"
    compileSdk = 34
    ndkVersion = "26.3.11579264"
    defaultConfig { minSdk = 23; consumerProguardFiles("consumer-rules.pro") }
    compileOptions { sourceCompatibility = JavaVersion.VERSION_1_8; targetCompatibility = JavaVersion.VERSION_1_8 }
}
// The native AAR is a separate module dependency, not embedded by the Android library plugin.
dependencies {
    compileOnly(files("../Artifacts/wuying-mobile.aar"))
    testImplementation("junit:junit:4.13.2")
    testImplementation("org.json:json:20240303")
}

tasks.withType<JavaCompile>().configureEach { options.encoding = "UTF-8" }
