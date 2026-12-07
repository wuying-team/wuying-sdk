plugins { id("com.android.application") }
android {
    namespace = "com.aliyun.wuying.smoke"
    compileSdk = 34
    ndkVersion = "26.3.11579264"
    useLibrary("android.test.runner")
    useLibrary("android.test.base")
    defaultConfig {
        applicationId = "com.aliyun.wuying.smoke"
        minSdk = 23
        targetSdk = 34
        testInstrumentationRunner = "android.test.InstrumentationTestRunner"
    }
    compileOptions { sourceCompatibility = JavaVersion.VERSION_1_8; targetCompatibility = JavaVersion.VERSION_1_8 }
}
dependencies {
    // Exercise the exact release artifacts handed to an app, not a project debug variant.
    implementation(files("../Artifacts/wuying-sdk-android.aar", "../Artifacts/wuying-mobile.aar"))
}

tasks.withType<JavaCompile>().configureEach { options.encoding = "UTF-8" }
