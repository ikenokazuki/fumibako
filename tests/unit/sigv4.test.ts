import { expect, test } from "bun:test";
import { signS3 } from "../../src/blobs/sigv4.ts";

// The examples in the Amazon S3 documentation, "Authenticating Requests: Using the Authorization Header".
test("signatures match the published examples", () => {
  const keys = { accessKeyId: "AKIAIOSFODNN7EXAMPLE", secretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY", region: "us-east-1" };
  const sign = (path: string, headers = {}) => signS3("GET", new URL(`https://examplebucket.s3.amazonaws.com${path}`), new Uint8Array(), keys, new Date("2013-05-24T00:00:00Z"), headers)["authorization"];
  expect(sign("/test.txt", { range: "bytes=0-9" })).toEndWith("SignedHeaders=host;range;x-amz-content-sha256;x-amz-date,Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41");
  expect(sign("/?max-keys=2&prefix=J")).toEndWith("Signature=34b48302e7b5fa45bde8084f4b7868a86f0a534bc59db6670ed5711ef69dc6f7");
});
