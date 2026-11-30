plugins {
    id("com.android.application") version "9.0.1"
}

val directCa = file("src/main/res/raw/dsh_direct_ca.pem").isFile
val releaseStore = System.getenv("DSH_RELEASE_KEYSTORE")
val releasePassword = System.getenv("DSH_RELEASE_PASSWORD")
require((releaseStore == null) == (releasePassword == null)) {
    "Configure DSH_RELEASE_KEYSTORE and DSH_RELEASE_PASSWORD together."
}

android {
    namespace = "local.dsh.mobilecontrol"
    compileSdk = 36

    defaultConfig {
        applicationId = "local.dsh.mobilecontrol.release"
        minSdk = 26
        targetSdk = 34
        versionCode = 1
        versionName = "1.0.0"
        buildConfigField("boolean", "DIRECT_CA", directCa.toString())
    }

    buildFeatures {
        buildConfig = true
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    signingConfigs {
        if (releaseStore != null) create("distribution") {
            storeFile = file(releaseStore)
            storePassword = releasePassword
            keyAlias = "dsh-mobile-control"
            keyPassword = releasePassword
        }
    }

    buildTypes {
        debug {
            applicationIdSuffix = ".debug"
        }
        release {
            if (releaseStore != null) signingConfig = signingConfigs.getByName("distribution")
        }
    }
}

dependencies {
    implementation("androidx.webkit:webkit:1.13.0")
    implementation(files("libs/dsh-tailnet.aar"))
}

