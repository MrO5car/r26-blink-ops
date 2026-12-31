#!/bin/bash
set -x
uname -m; sw_vers -productVersion; sysctl -n hw.model machdep.cpu.brand_string 2>/dev/null || true
echo "--- SEP/hardware probe ---"
ioreg -l 2>/dev/null | grep -i -E "AppleSEP|SecureEnclave|Secure Enclave" | head -10 || true
system_profiler SPiBridgeDataType 2>/dev/null | head -20 || true
xcrun swiftc -O -framework DeviceCheck -framework CryptoKit -framework Foundation attest/main.swift -o attest_bin
cat > "$RUNNER_TEMP/ent.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>com.apple.developer.devicecheck.appattest-environment</key>
  <string>development</string>
</dict>
</plist>
PLIST
echo "===== A0: no entitlement, ad-hoc ====="
codesign --force --sign - --timestamp=none attest_bin
./attest_bin probe; echo "EXIT_A0=$?"
echo "===== B0: self-signed cert setup ====="
openssl req -x509 -newkey rsa:2048 -keyout "$RUNNER_TEMP/key.pem" -out "$RUNNER_TEMP/cert.pem" -days 30 -nodes -subj "/CN=R32 Dev" -addext "extendedKeyUsage=codeSigning" -addext "keyUsage=digitalSignature" -addext "basicConstraints=critical,CA:false" 2>/dev/null
KC="$RUNNER_TEMP/r32.keychain"
security create-keychain -p r32pw "$KC" || true
security unlock-keychain -p r32pw "$KC"
security set-keychain-settings "$KC"
openssl pkcs12 -export -legacy -inkey "$RUNNER_TEMP/key.pem" -in "$RUNNER_TEMP/cert.pem" -out "$RUNNER_TEMP/id.p12" -passout pass:r32pw -name "R32 Dev"
security import "$RUNNER_TEMP/id.p12" -k "$KC" -P r32pw -T /usr/bin/codesign -T /usr/bin/security || true
security set-key-partition-list -S apple-tool:,apple:,codesign: -s -k r32pw "$KC" >/dev/null 2>&1 || true
security list-keychains -d user -s "$KC" $(security list-keychains -d user | tr -d '"')
security find-identity -v -p codesigning | head -8
echo "===== B1: self-signed cert, no entitlement ====="
codesign --force --keychain "$KC" --sign "R32 Dev" --timestamp=none attest_bin; echo "SIGN_B1=$?"
codesign -dv --verbose=4 attest_bin 2>&1 | grep -E "Authority|Identifier|TeamIdentifier|Signature|flags" || true
./attest_bin probe; echo "EXIT_B1=$?"
echo "===== B2: self-signed cert + entitlement ====="
codesign --force --keychain "$KC" --sign "R32 Dev" --entitlements "$RUNNER_TEMP/ent.plist" --timestamp=none attest_bin; echo "SIGN_B2=$?"
codesign -d --entitlements - attest_bin 2>&1 | head -12 || true
./attest_bin probe; echo "EXIT_B2=$?"
echo "===== B3: ad-hoc + entitlement (control) ====="
codesign --force --sign - --entitlements "$RUNNER_TEMP/ent.plist" --timestamp=none attest_bin
./attest_bin probe; echo "EXIT_B3=$?"
echo "===== crash/log ====="
ls -la ~/Library/Logs/DiagnosticReports 2>/dev/null | tail -5
log show --last 3m --style compact --predicate 'process == "amfid" OR eventMessage CONTAINS[c] "attest_bin"' 2>/dev/null | grep -i -E "amfi|entitle|attest_bin|error" | tail -30 || true
