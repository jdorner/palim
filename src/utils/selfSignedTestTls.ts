/**
 * A self-signed certificate for tests with a local TLS server. It is valid for
 * `app.test`, `localhost` and `127.0.0.1` until the year 2126, and the key
 * protects nothing: use it in tests only.
 *
 * @module
 */

/** Certificate and private key, as `Bun.serve({ tls })` takes them. */
export const SELF_SIGNED_TEST_TLS = {
  cert: `-----BEGIN CERTIFICATE-----
MIIBhzCCASygAwIBAgIUI3gGZnnbvcwk8QYZp2MMFpEte9swCgYIKoZIzj0EAwIw
FTETMBEGA1UEAwwKcGFsaW0tdGVzdDAgFw0yNjEyMjgxNDA5NThaGA8yMTI2MTIw
NDE0MDk1OFowFTETMBEGA1UEAwwKcGFsaW0tdGVzdDBZMBMGByqGSM49AgEGCCqG
SM49AwEHA0IABC7UcOl5tANNQ7BqfaUTRO1Ra1ulDcxnj153hyiKLI5B1A4H2A+p
vlpQxCBwgGtl7GqurBHxEE1CXUCax/AWYI+jWDBWMB0GA1UdDgQWBBQlQVRqAA8A
MIhHjEwiRrdDRbB3vzAPBgNVHRMBAf8EBTADAQH/MCQGA1UdEQQdMBuCCGFwcC50
ZXN0gglsb2NhbGhvc3SHBH8AAAEwCgYIKoZIzj0EAwIDSQAwRgIhAOlgFRPzGIsX
5NYhUZhNLShNPMbkMnqU5w0A9pR2cV90AiEAzlYZVXg3yNvypBcU4yq2Yc5BONIi
WSM40//Zzu/11/A=
-----END CERTIFICATE-----`,
  key: `-----BEGIN PRIVATE KEY-----
MIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQg5LCzwBdSq1e6g3ve
mHhXsaXxiR6Z9oKfSo9Aadxe6XahRANCAAQu1HDpebQDTUOwan2lE0TtUWtbpQ3M
Z49ed4coiiyOQdQOB9gPqb5aUMQgcIBrZexqrqwR8RBNQl1AmsfwFmCP
-----END PRIVATE KEY-----`,
};
