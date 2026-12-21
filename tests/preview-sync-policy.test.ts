import {test,expect} from "bun:test";
import {candidateToken,tokenMatches,tokenDigest,previewSyncAllowed} from "../src/lib/preview-sync-policy";
const prod="postgresql://u:p@production.test/db";
const dedicated="postgresql://u:p@preview.test/db?schema=betiq";
const env={VERCEL_ENV:"preview",VERCEL_GIT_COMMIT_REF:"betiq-v2",DATABASE_URL:prod,BETIQ_PREVIEW_DATABASE_URL:dedicated};
test("preview cron only uses v2 and dedicated private schema",()=>{
 expect(previewSyncAllowed(env)).toBe(true);
 expect(previewSyncAllowed({...env,VERCEL_ENV:"production"})).toBe(false);
 expect(previewSyncAllowed({...env,VERCEL_GIT_COMMIT_REF:"another"})).toBe(false);
 expect(previewSyncAllowed({...env,BETIQ_PREVIEW_DATABASE_URL:prod})).toBe(false);
 expect(previewSyncAllowed({...env,BETIQ_PREVIEW_DATABASE_URL:"postgresql://u:p@preview.test/db"})).toBe(false);
});
test("only fixed-length bearer and constant-time digest comparison",()=>{
 const token="a".repeat(64), other="b".repeat(64);
 expect(candidateToken("Bearer "+token)).toBe(token);
 expect(candidateToken(token)).toBeNull();
 expect(candidateToken("Bearer "+token+"x")).toBeNull();
 expect(tokenMatches(token,tokenDigest(token))).toBe(true);
 expect(tokenMatches(other,tokenDigest(token))).toBe(false);
 expect(tokenMatches(token,"not-a-digest")).toBe(false);
});
