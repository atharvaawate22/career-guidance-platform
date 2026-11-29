Profile: loadtest/results/profile/after-fix7-serialized.cpuprofile
Sampled 104.9 s, busy (non-idle) 36.0 s

| Category | Self time (s) | % of busy |
|---|---:|---:|
| GC | 13.07 | 36.3% |
| startup: module loading | 6.03 | 16.7% |
| node core | 5.01 | 13.9% |
| V8/program | 2.13 | 5.9% |
| app code | 1.95 | 5.4% |
| pg (driver + row parsing) | 1.26 | 3.5% |
| express | 1.01 | 2.8% |
| ioredis | 0.94 | 2.6% |
| pino logging | 0.69 | 1.9% |
| native: writev | 0.61 | 1.7% |
| zod | 0.48 | 1.3% |
| other deps | 0.39 | 1.1% |
| native: utf8Slice | 0.36 | 1.0% |
| native: (anonymous) | 0.35 | 1.0% |
| native: writeUtf8String | 0.25 | 0.7% |
| JSON.stringify | 0.24 | 0.7% |
| native: writeBuffer | 0.18 | 0.5% |
| helmet | 0.18 | 0.5% |
| native: update | 0.16 | 0.5% |
| native: close | 0.14 | 0.4% |
| native: writeString | 0.13 | 0.4% |
| native: runMicrotasks | 0.11 | 0.3% |
| JSON.parse | 0.10 | 0.3% |
| native: get length | 0.10 | 0.3% |
| native: Hash | 0.07 | 0.2% |
| native: FSReqCallback | 0.05 | 0.2% |
| sentry | 0.01 | 0.0% |
| native: remove | 0.00 | 0.0% |
| native: init | 0.00 | 0.0% |
| native: getLibuvNow | 0.00 | 0.0% |
| native: getpeername | 0.00 | 0.0% |
| native: connect | 0.00 | 0.0% |
| native: setNoDelay | 0.00 | 0.0% |
| native: start | 0.00 | 0.0% |
| native: WriteWrap | 0.00 | 0.0% |
| native: RegExp: ^[\^_`a-zA-Z\-0-9!#$%&'*+.|~]+$ | 0.00 | 0.0% |
| native: read | 0.00 | 0.0% |
| native: setCiphers | 0.00 | 0.0% |
| native: initialize | 0.00 | 0.0% |
| native: readStart | 0.00 | 0.0% |
| native: RegExp: [^\t\x20-\x7e\x80-\xff] | 0.00 | 0.0% |
| etag/hash | 0.00 | 0.0% |
| native: getAsyncId | 0.00 | 0.0% |
| native: isAnyArrayBuffer | 0.00 | 0.0% |
| native: RegExp: ^(?:\/)(?:\/$)?$ | 0.00 | 0.0% |
| native: RegExp: ^(?:\/api\/v1\/cap-schedule-events)(?:\/$)?(?=\/|$) | 0.00 | 0.0% |
| native: compileFunction | 0.00 | 0.0% |
| native: digest | 0.00 | 0.0% |
| native: RegExp: ;|, | 0.00 | 0.0% |
| native: utf8Write | 0.00 | 0.0% |
| native: getHashes | 0.00 | 0.0% |
| native: HTTPParser | 0.00 | 0.0% |
| native: RegExp: ^(?:\/api\/v1\/ready)(?:\/$)?$ | 0.00 | 0.0% |

| Top functions by self time | Self time (s) | % of busy |
|---|---:|---:|
| `(garbage collector)  [(native)]` | 13.07 | 36.3% |
| `wrapSafe  [node:internal/modules/cjs/loader:1422]` | 2.22 | 6.2% |
| `(program)  [(native)]` | 2.13 | 5.9% |
| `writev  [(native)]` | 0.61 | 1.7% |
| `Module._load  [node:internal/modules/cjs/loader:1003]` | 0.56 | 1.6% |
| `slice  [node:buffer:635]` | 0.49 | 1.4% |
| `parseRow  [pg:63]` | 0.46 | 1.3% |
| `(anonymous)  [app:modules/cutoffs/cutoffs.service.js:52]` | 0.43 | 1.2% |
| `next  [router:188]` | 0.40 | 1.1% |
| `dlopen  [(native)]` | 0.40 | 1.1% |
| `realpathSync  [node:fs:2664]` | 0.39 | 1.1% |
| `compileForInternalLoader  [node:internal/bootstrap/realm:383]` | 0.38 | 1.1% |
| `utf8Slice  [(native)]` | 0.36 | 1.0% |
| `(anonymous)  [(native)]` | 0.35 | 1.0% |
| `loggingMiddleware  [pino-http:138]` | 0.33 | 0.9% |
| `parseDataRowMessage  [pg-protocol:227]` | 0.32 | 0.9% |
| `readFileUtf8  [(native)]` | 0.31 | 0.9% |
| `read  [node:internal/modules/package_json_reader:48]` | 0.31 | 0.8% |
| `addRootCerts  [(native)]` | 0.30 | 0.8% |
| `compileFunctionForCJSLoader  [(native)]` | 0.28 | 0.8% |
| `write  [node:buffer:634]` | 0.25 | 0.7% |
| `writeUtf8String  [(native)]` | 0.25 | 0.7% |
| `stringify  [pino:375]` | 0.24 | 0.7% |
| `getCutoffs  [app:modules/cutoffs/cutoffs.controller.js:154]` | 0.21 | 0.6% |
