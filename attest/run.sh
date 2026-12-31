#!/bin/bash
set -x
uname -m; sw_vers -productVersion; sysctl -n hw.model machdep.cpu.brand_string 2>/dev/null || true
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
M="${MODE:-probe}"
echo "===== A0: no entitlement, ad-hoc ====="
codesign --force --sign - --timestamp=none attest_bin
./attest_bin probe; echo "EXIT_A0=$?"
echo "===== A1: entitlement, ad-hoc ====="
codesign --force --sign - --entitlements "$RUNNER_TEMP/ent.plist" --timestamp=none attest_bin
./attest_bin probe; echo "EXIT_A1=$?"
echo "===== A2: entitlement, self-signed cert ====="
openssl req -x509 -newkey rsa:2048 -keyout "$RUNNER_TEMP/key.pem" -out "$RUNNER_TEMP/cert.pem" -days 30 -nodes -subj "/CN=R32 Dev" -addext "extendedKeyUsage=codeSigning" -addext "keyUsage=digitalSignature" -addext "basicConstraints=critical,CA:false" 2>/dev/null
security create-keychain -p r32pw "$RUNNER_TEMP/r32.keychain" || true
security unlock-keychain -p r32pw "$RUNNER_TEMP/r32.keychain"
openssl pkcs12 -export -inkey "$RUNNER_TEMP/key.pem" -in "$RUNNER_TEMP/cert.pem" -out "$RUNNER_TEMP/id.p12" -passout pass:r32pw -name "R32 Dev"
security import "$RUNNER_TEMP/id.p12" -k "$RUNNER_TEMP/r32.keychain" -P r32pw -T /usr/bin/codesign || true
security set-key-partition-list -S apple-tool:,apple: -s -k r32pw "$RUNNER_TEMP/r32.keychain" >/dev/null 2>&1 || true
security list-keychains -d user -s "$RUNNER_TEMP/r32.keychain" $(security list-keychains -d user | tr -d '"')
security find-identity -v -p codesigning | head -5
codesign --force --keychain "$RUNNER_TEMP/r32.keychain" --sign "R32 Dev" --entitlements "$RUNNER_TEMP/ent.plist" --timestamp=none attest_bin; echo "SIGN_A2=$?"
codesign -dv --verbose=4 attest_bin 2>&1 | grep -E "Authority|Identifier|TeamIdentifier|Signature" || true
./attest_bin probe; echo "EXIT_A2=$?"
echo "===== A3: entitlement, ad-hoc, run full ====="
codesign --force --sign - --entitlements "$RUNNER_TEMP/ent.plist" --timestamp=none attest_bin
PUBKEY="${PUBKEY:-}" VARIANTS="${VARIANTS:-0,1,5,2,3,4}" ./attest_bin full; echo "EXIT_A3=$?"
echo "===== crash/log ====="
ls -la ~/Library/Logs/DiagnosticReports 2>/dev/null | tail -5
log show --last 3m --style compact --predicate 'process == "amfid" OR eventMessage CONTAINS[c] "attest_bin"' 2>/dev/null | tail -40 || true
