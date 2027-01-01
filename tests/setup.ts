import { afterEach } from "vitest";
import { resetErasureTombstoneMocksForTests } from "./definition-mocks";

afterEach(() => {
  resetErasureTombstoneMocksForTests();
});
