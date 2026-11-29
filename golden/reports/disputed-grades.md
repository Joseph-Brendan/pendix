# Disputed golden grades

The credit tier passed the golden gate at 88.2% overall. The subscriber tier finished at 84.1% overall. Its goal and context exact rates were 79.4% (one exact match short of 80%) and its steps off-by-two rate was 5.9% (two prompts, one over the 5% limit).

The subscriber primary `google/gemini-4-argon` could not run: the Google key is on the free tier and the provider returned `limit: 0` quota for that model. The tier was graded by the configured fallback `deepseek/deepseek-v4-pro`, which also recorded the credit tier's earlier results.

These are the prompts where the credit model and the subscriber model agree with each other and disagree with the human grade. The reports print only the ten worst disagreements, so g22 is included from the earlier credit run where it had the same model score.

| ID | Human scores | Credit model | Subscriber model | My view |
| --- | --- | --- | --- | --- |
| g26 | G2 Ctx1 Con1 V1 S0 (total 5) | G2 Ctx1 Con1 V2 S2 (total 8) | G2 Ctx1 Con2 V1 S2 (total 8) | Models are right on steps. Optimising every image is one scoped task with a measurable limit, not several unordered deliverables. Human steps 0 is harsh. |
| g12 | G2 Ctx1 Con1 V0 S2 (total 6) | G2 Ctx2 Con2 V0 S2 (total 8) | G2 Ctx2 Con2 V0 S2 (total 8) | Models are right. The prompt names the database, the table and every column, which is enough to start; the ORM and migration tool are implementation choices. A unique email is a clear data constraint. |
| g06 | G1 Ctx1 Con0 V0 S0 (total 2) | G1 Ctx0 Con0 V0 S0 (total 1) | G0 Ctx0 Con0 V0 S0 (total 0) | Human is right on context. A described symptom is context 1 under the rubric even without a file or error text. Both models under-score this. |
| g10 | G1 Ctx1 Con0 V0 S0 (total 2) | G1 Ctx0 Con0 V0 S0 (total 1) | G1 Ctx0 Con0 V0 S0 (total 1) | Human is right on context. A list of the parts to build is context 1, not 0. |
| g14 | G2 Ctx2 Con0 V1 S1 (total 6) | G2 Ctx2 Con1 V1 S1 (total 7) | G1 Ctx2 Con1 V0 S1 (total 5) | Human is right on constraints. "Line by line" is a format request, not a technical limit, so constraints 0 is correct. |
| g16 | G2 Ctx1 Con0 V0 S0 (total 3) | G1 Ctx1 Con0 V0 S0 (total 2) | G1 Ctx0 Con0 V0 S0 (total 1) | Human is right on goal. "Send a verification email after signup" is a clear outcome even though the token flow is not specified. Goal 2 is fair. |
| g22 | G1 Ctx1 Con0 V0 S0 (total 2) | G1 Ctx1 Con0 V0 S2 (total 4) in the earlier credit run | G1 Ctx1 Con0 V0 S2 (total 4) | Models are right on steps. Asking why one environment value is undefined is one small bounded diagnostic step. Human steps 0 treats it as no structure at all, which is too harsh. |

I did not change the human grades. If these are accepted, the subscriber tier would clear the remaining goal, context and steps gaps without weakening the credit tier.
