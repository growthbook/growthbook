import { useRouter } from "next/router";
import { DataSourceInterfaceWithParams } from "shared/types/datasource";
import { useDefinitions } from "@/services/DefinitionsContext";
import { useLocalStorage } from "@/hooks/useLocalStorage";
import useOrgSettings from "@/hooks/useOrgSettings";

export const LAST_DATASOURCE_KEY = "dimensions:datasource";

// The Dimensions page takes the Data Source from the URL, then the org default,
// then the last one used, then the first.
export default function useSelectedDatasource(): {
  datasource: DataSourceInterfaceWithParams | null;
  options: DataSourceInterfaceWithParams[];
  setDatasource: (id: string) => void;
} {
  const router = useRouter();
  const { datasources } = useDefinitions();
  const settings = useOrgSettings();
  const [lastUsed, setLastUsed] = useLocalStorage<string>(
    LAST_DATASOURCE_KEY,
    "",
  );

  const options = datasources.filter((d) => d.properties?.dimensions);
  const fromUrl =
    typeof router.query.datasource === "string" ? router.query.datasource : "";
  const datasource =
    [fromUrl, settings?.defaultDataSource, lastUsed]
      .map((id) => options.find((d) => d.id === id))
      .find(Boolean) ??
    options[0] ??
    null;

  const setDatasource = (id: string) => {
    setLastUsed(id);
    router.replace(
      { pathname: router.pathname, query: { ...router.query, datasource: id } },
      undefined,
      { shallow: true },
    );
  };

  return { datasource, options, setDatasource };
}
