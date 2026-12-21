import { flatRoutes } from "@react-router/fs-routes";
import { filterDevOnlyRoutes } from "./lib/dev-routes.server";

export default flatRoutes().then((routes) => filterDevOnlyRoutes(routes));
