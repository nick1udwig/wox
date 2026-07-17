import type { AppConfig } from "../config";
import { AppError, sanitizeXError } from "../errors";
import { FixtureXGateway } from "./fixture-gateway";
import type { GatewayProvider, XGateway } from "./gateway";
import { XTokenStore } from "./token-store";
import { XdkGateway } from "./xdk-gateway";

export class XGatewayProvider implements GatewayProvider {
  readonly fixture = new FixtureXGateway();

  constructor(
    private readonly config: AppConfig,
    private readonly tokens: XTokenStore,
  ) {}

  connectFixture(): void {
    this.tokens.saveFixtureAccount(this.fixture.fixtureAccount);
  }

  async getGateway(): Promise<XGateway> {
    if (this.config.xMode === "fixture") return this.fixture;
    try {
      return new XdkGateway(await this.tokens.getAccessToken(), this.tokens.getAccount()?.user ?? null);
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw sanitizeXError(error);
    }
  }
}
