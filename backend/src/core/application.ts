import type { PiLabConfig } from "../config.js";
import { PythonRuntimeClient } from "../runtime-client.js";

/** Only the application that spawned a runtime can stop it. */
export class PiLabApplication {
  readonly client: PythonRuntimeClient;
  constructor(config: PiLabConfig) {
    this.client = new PythonRuntimeClient(config.runtimeUrl, {
      workspaceRoot: config.workspaceRoot,
      pilabHomeDir: config.pilabHomeDir,
    });
  }

  close() {
    return this.client.stopManagedRuntime();
  }
}
