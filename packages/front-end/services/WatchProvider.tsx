import {
  FC,
  createContext,
  useContext,
  useMemo,
  useCallback,
  ReactNode,
} from "react";
import { WATCH_LISTS, type WatchedEntityType } from "shared/validators";
import { useUser } from "./UserContext";

type WatchContextValue = {
  watchedExperiments: string[];
  watchedFeatures: string[];
  isWatching: (type: WatchedEntityType, id: string) => boolean;
  refreshWatching: () => void | Promise<void>;
};

const WatchContext = createContext<WatchContextValue>({
  watchedExperiments: [],
  watchedFeatures: [],
  isWatching: () => false,
  refreshWatching: () => {
    // nothing by default
  },
});

export const useWatching = (): WatchContextValue => {
  return useContext(WatchContext);
};

const WatchProvider: FC<{ children: ReactNode }> = ({ children }) => {
  const { refreshOrganization, watching } = useUser();
  const isWatching = useCallback(
    (type: WatchedEntityType, id: string) =>
      watching[WATCH_LISTS[type]].includes(id),
    [watching],
  );
  const value = useMemo(
    () => ({
      watchedExperiments: watching.experiments,
      watchedFeatures: watching.features,
      isWatching,
      refreshWatching: refreshOrganization,
    }),
    [watching, isWatching, refreshOrganization],
  );

  return (
    <WatchContext.Provider value={value}>{children}</WatchContext.Provider>
  );
};

export default WatchProvider;
