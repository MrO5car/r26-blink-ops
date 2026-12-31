import Foundation
import DeviceCheck
import CryptoKit

func log(_ s: String) { print(s); fflush(stdout) }

func hexToData(_ s: String) -> Data? {
    let chars = Array(s.lowercased())
    if chars.count % 2 != 0 { return nil }
    var d = Data()
    var i = 0
    while i < chars.count {
        guard let hi = chars[i].hexDigitValue, let lo = chars[i+1].hexDigitValue else { return nil }
        d.append(UInt8(hi * 16 + lo))
        i += 2
    }
    return d
}

func sha256(_ d: Data) -> Data { Data(SHA256.hash(data: d)) }
func hex(_ d: Data) -> String { d.map { String(format: "%02x", $0) }.joined() }

func http(_ method: String, _ urlStr: String, body: Data? = nil, headers: [String:String] = [:], timeout: TimeInterval = 90) -> (Int, Data) {
    guard let url = URL(string: urlStr) else { return (-2, Data()) }
    var req = URLRequest(url: url)
    req.httpMethod = method
    req.timeoutInterval = timeout
    for (k,v) in headers { req.setValue(v, forHTTPHeaderField: k) }
    if let b = body {
        req.httpBody = b
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
    }
    let sem = DispatchSemaphore(value: 0)
    var status = 0
    var data = Data()
    let t = URLSession.shared.dataTask(with: req) { d, r, e in
        if let h = r as? HTTPURLResponse { status = h.statusCode }
        if let d = d { data = d }
        if let e = e { log("HTTPERR \(urlStr): \(e.localizedDescription)") }
        sem.signal()
    }
    t.resume()
    _ = sem.wait(timeout: .now() + timeout + 20)
    return (status, data)
}

func jget(_ urlStr: String) -> (Int, [String: Any]) {
    let (s, d) = http("GET", urlStr)
    let obj = (try? JSONSerialization.jsonObject(with: d)) as? [String: Any] ?? [:]
    return (s, obj)
}

func errStr(_ e: Error) -> String {
    let ns = e as NSError
    return "\(e.localizedDescription) [domain=\(ns.domain) code=\(ns.code)]"
}

let svc = DCAppAttestService.shared

func clientDataHash(_ variant: Int, _ challengeHex: String, _ pc: String) -> Data? {
    guard let cb = hexToData(challengeHex) else { return nil }
    let pcData = Data(base64Encoded: pc) ?? Data()
    switch variant {
    case 0: return sha256(cb)
    case 1: return cb
    case 2: return sha256(Data(challengeHex.utf8))
    case 3: return sha256(pcData)
    case 4: return sha256(Data(pc.utf8))
    case 5: return sha256(sha256(cb))
    default: return nil
    }
}

let args = CommandLine.arguments
let mode = args.count > 1 ? args[1] : "full"
let env = ProcessInfo.processInfo.environment
let apiBase = env["API_BASE"] ?? "https://api.pig.gy"
let pubkey = env["PUBKEY"] ?? ""
let variants = (env["VARIANTS"] ?? "0,1,5,2,3,4").split(separator: ",").compactMap { Int($0.trimmingCharacters(in: .whitespaces)) }

log("R32_INFO mode=\(mode) isSupported=\(svc.isSupported) variants=\(variants)")

if mode == "probe" {
    if svc.isSupported {
        let sem = DispatchSemaphore(value: 0)
        svc.generateKey { k, e in
            if let k = k { log("PROBE_GENKEY_OK keyId=\(k)") } else { log("PROBE_GENKEY_ERR \(e.map { errStr($0) } ?? "nil")") }
            sem.signal()
        }
        _ = sem.wait(timeout: .now() + 60)
    }
    exit(0)
}

if !svc.isSupported {
    log("RESULT_NOT_SUPPORTED")
    exit(2)
}

var okKeyId: String? = nil

if mode == "full" || mode == "attest" {
    for v in variants {
        let (cs, cobj) = jget("\(apiBase)/v1/auth/attest/challenge")
        let challengeHex = (cobj["challenge"] as? String) ?? ""
        let pc = (cobj["protectedChallenge"] as? String) ?? ""
        log("ATTEST_CHALLENGE variant=\(v) status=\(cs) challenge=\(challengeHex) pcLen=\(pc.count)")
        guard let hash = clientDataHash(v, challengeHex, pc) else { log("VARIANT_\(v)_HASH_NIL"); continue }
        log("ATTEST_VARIANT \(v) clientDataHash=\(hex(hash))")
        let sem1 = DispatchSemaphore(value: 0)
        var keyId: String? = nil
        svc.generateKey { k, e in
            if let k = k { keyId = k } else { log("GENERATEKEY_ERR variant=\(v) \(e.map { errStr($0) } ?? "nil")") }
            sem1.signal()
        }
        _ = sem1.wait(timeout: .now() + 60)
        guard let kid = keyId else { log("NO_KEYID variant=\(v)"); continue }
        log("KEYID variant=\(v) \(kid)")
        let sem2 = DispatchSemaphore(value: 0)
        var att: Data? = nil
        svc.attestKey(kid, clientDataHash: hash) { a, e in
            if let a = a { att = a } else { log("ATTESTKEY_ERR variant=\(v) \(e.map { errStr($0) } ?? "nil")") }
            sem2.signal()
        }
        _ = sem2.wait(timeout: .now() + 90)
        guard let attData = att else { continue }
        log("ATTEST_LEN variant=\(v) bytes=\(attData.count)")
        let body: [String: Any] = ["keyId": kid, "attestation": attData.base64EncodedString(), "protectedChallenge": pc]
        let (ps, pd) = http("POST", "\(apiBase)/v1/auth/attest", body: try! JSONSerialization.data(withJSONObject: body))
        let pstr = String(data: pd, encoding: .utf8) ?? ""
        log("ATTEST_POST variant=\(v) keyId=\(kid) status=\(ps) body=\(pstr)")
        if ps == 200 {
            okKeyId = kid
            log("ATTEST_FULL variant=\(v) keyId=\(kid) pc=\(pc) attB64=\(attData.base64EncodedString())")
            break
        }
    }
    if okKeyId == nil {
        log("RESULT_NO_ATTEST")
        exit(3)
    }
}

if let kid = okKeyId ?? env["KEYID"], (mode == "full" || mode == "assert") {
    if pubkey.isEmpty { log("RESULT_NO_PUBKEY"); exit(4) }
    let (cs, cobj) = jget("\(apiBase)/v1/auth/challenge?publicKey=\(pubkey)")
    let challengeHex = (cobj["challenge"] as? String) ?? ""
    let pc = (cobj["protectedChallenge"] as? String) ?? ""
    log("VERIFY_CHALLENGE status=\(cs) pubkey=\(pubkey) challenge=\(challengeHex) pc=\(pc)")
    var res: [String: String] = ["keyId": kid, "challenge": challengeHex, "protectedChallenge": pc]
    for v in variants {
        guard let hash = clientDataHash(v, challengeHex, pc) else { continue }
        let sem = DispatchSemaphore(value: 0)
        svc.generateAssertion(kid, clientDataHash: hash) { a, e in
            if let a = a {
                res["assertion_\(v)"] = a.base64EncodedString()
                log("ASSERTION_\(v)_OK b64len=\(a.base64EncodedString().count)")
            } else {
                log("ASSERTION_ERR variant=\(v) \(e.map { errStr($0) } ?? "nil")")
            }
            sem.signal()
        }
        _ = sem.wait(timeout: .now() + 60)
    }
    log("R32_RESULT_BEGIN")
    if let jd = try? JSONSerialization.data(withJSONObject: res), let js = String(data: jd, encoding: .utf8) {
        log("R32_RESULT_JSON " + js)
    }
    log("R32_RESULT_END")
}
