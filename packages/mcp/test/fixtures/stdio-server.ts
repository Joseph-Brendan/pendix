import { createRecorderStateStore } from "@pendix/recorder"
import { entitlementsFor, type PlanId } from "@pendix/shared/plans"
import { servePendixMcp } from "../../src/index.js"

const apiUrl = process.env.PENDIX_MCP_TEST_API_URL
const dataDir = process.env.PENDIX_MCP_TEST_DATA_DIR
const token = process.env.PENDIX_MCP_TEST_TOKEN
const plan = (process.env.PENDIX_MCP_TEST_PLAN ?? "solo") as PlanId

if (!apiUrl || !dataDir) {
  throw new Error("The MCP stdio fixture needs PENDIX_MCP_TEST_API_URL and PENDIX_MCP_TEST_DATA_DIR.")
}

const account = {
  display_name: "Tomi Teen",
  plan,
  credits: Number(process.env.PENDIX_MCP_TEST_CREDITS ?? "7"),
  entitlements: entitlementsFor(plan),
  offline: false,
}

await servePendixMcp({
  dataDir,
  apiUrl,
  projectDir: dataDir,
  stateStore: createRecorderStateStore(dataDir),
  getAuth: async () =>
    token
      ? { signedIn: true, token, account }
      : { signedIn: false, message: "Not signed in. Run `pendix login` to sign in." },
})
