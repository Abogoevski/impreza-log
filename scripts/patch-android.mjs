// Run after "npx cap add android": signing (so updates install over the old version), version number, icons.
import { appendFileSync, cpSync, readFileSync, writeFileSync } from 'fs';
const n = Number(process.env.BUILD_NUMBER || 1);
appendFileSync('android/app/build.gradle', `
android {
    defaultConfig {
        versionCode ${n}
        versionName "1.${n}"
    }
    signingConfigs {
        il {
            storeFile file(System.getenv("IL_KS_FILE") ?: "missing.p12")
            storePassword System.getenv("IL_KS_PASS")
            keyAlias "imprezalog"
            keyPassword System.getenv("IL_KS_PASS")
            storeType "pkcs12"
        }
    }
    buildTypes {
        debug {
            signingConfig signingConfigs.il
        }
    }
}
`);
cpSync('android-res', 'android/app/src/main/res', { recursive: true });
const bg = 'android/app/src/main/res/values/ic_launcher_background.xml';
writeFileSync(bg, readFileSync(bg, 'utf8').replace(/#[0-9A-Fa-f]{6}/, '#0F2457'));
console.log('android project patched, build ' + n);
