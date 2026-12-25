#!/usr/bin/env bash
# 缓存管家 APK 构建脚本（不依赖 Gradle / Android Studio）
# 需要：JDK 17、Android SDK 的 build-tools + platforms/android-34
set -euo pipefail
cd "$(dirname "$0")"

JDK=${JDK17_HOME:-"/d/Program Files/VSC-插件/Android/openjdk/jdk-17.0.14"}
SDK=${ANDROID_SDK_ROOT:-"/d/Program Files/vs/VSC-插件/Android/android-sdk"}
BT="$SDK/build-tools/35.0.0"
PLATFORM="$SDK/platforms/android-34/android.jar"
OUT=../dist
NAME=BiliCacheManager-4.0.0

for p in "$JDK/bin/javac.exe" "$BT/aapt2.exe" "$BT/zipalign.exe" "$BT/lib/d8.jar" "$BT/lib/apksigner.jar" "$PLATFORM"; do
  if [ ! -e "$p" ]; then echo "缺少依赖: $p"; exit 1; fi
done

echo "[1/7] 同步前端资源"
rm -rf build assets
mkdir -p build/gen build/classes build/dex build/apk assets/app "$OUT"
cp ../index.html assets/app/
cp -r ../css ../js assets/app/
mkdir -p assets/app/icons
cp ../icons/icon-192.png ../icons/icon-512.png assets/app/icons/

echo "[2/7] 编译资源 (aapt2)"
"$BT/aapt2.exe" compile --dir res -o build/res.zip
"$BT/aapt2.exe" link -o build/apk/base.apk \
  -I "$PLATFORM" \
  --manifest AndroidManifest.xml \
  -A assets \
  --java build/gen \
  --auto-add-overlay \
  build/res.zip

echo "[3/7] 编译 Java (javac 17 -> target 8)"
find src build/gen -name "*.java" > build/sources.txt
MSYS2_ARG_CONV_EXCL='*' MSYS_NO_PATHCONV=1 "$JDK/bin/javac.exe" \
  -encoding UTF-8 -source 8 -target 8 -nowarn \
  -cp "$(cygpath -w "$PLATFORM")" -d build/classes @"build/sources.txt"

echo "[4/7] dex (d8)"
"$JDK/bin/java.exe" -cp "$BT/lib/d8.jar" com.android.tools.r8.D8 \
  --release --lib "$PLATFORM" --min-api 23 --output build/dex \
  $(find build/classes -name "*.class")

echo "[5/7] 打包 dex"
python - <<'PY'
import zipfile
with zipfile.ZipFile('build/apk/base.apk', 'a', zipfile.ZIP_DEFLATED) as z:
    z.write('build/dex/classes.dex', 'classes.dex')
PY

echo "[6/7] 对齐 (zipalign)"
"$BT/zipalign.exe" -f -p 4 build/apk/base.apk build/apk/aligned.apk

echo "[7/7] 签名 (apksigner)"
if [ ! -f keystore.jks ]; then
  "$JDK/bin/keytool.exe" -genkeypair -keystore keystore.jks -alias bilicache \
    -keyalg RSA -keysize 2048 -validity 10000 \
    -storepass bilicache -keypass bilicache \
    -dname "CN=BiliCache Manager, O=Personal, C=CN" 2>/dev/null
  echo "  已生成签名密钥 keystore.jks（密码 bilicache，请自行保管，升级要用同一把）"
fi
"$JDK/bin/java.exe" -jar "$BT/lib/apksigner.jar" sign \
  --ks keystore.jks --ks-pass pass:bilicache --key-pass pass:bilicache \
  --min-sdk-version 23 --v1-signing-enabled true --v2-signing-enabled true \
  --out "$OUT/$NAME.apk" build/apk/aligned.apk

"$JDK/bin/java.exe" -jar "$BT/lib/apksigner.jar" verify --print-certs "$OUT/$NAME.apk" | head -6
echo
ls -lh "$OUT/$NAME.apk"
