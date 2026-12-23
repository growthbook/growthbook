import {
  ReactNode,
  createContext,
  useContext,
  useEffect,
  useState,
} from "react";
import type { BreadcrumbItem } from "@/ui/Breadcrumbs";

interface PageHeadContextInterface {
  breadcrumb: BreadcrumbItem[];
  setBreadcrumb: (breadcrumb: BreadcrumbItem[]) => void;
  /**
   * Set by Custom404. The breadcrumb falls back to a name derived from the
   * route, which on a 404 names a page that isn't being shown.
   */
  hideBreadcrumb: boolean;
  setHideBreadcrumb: (hide: boolean) => void;
}

export const PageHeadContext = createContext<PageHeadContextInterface>({
  breadcrumb: [],
  setBreadcrumb: () => undefined,
  hideBreadcrumb: false,
  setHideBreadcrumb: () => undefined,
});

export function usePageHead() {
  return useContext(PageHeadContext);
}

export function PageHeadProvider({ children }: { children: ReactNode }) {
  const [breadcrumb, setBreadcrumb] = useState<BreadcrumbItem[]>([]);
  const [hideBreadcrumb, setHideBreadcrumb] = useState(false);

  return (
    <PageHeadContext.Provider
      value={{ breadcrumb, setBreadcrumb, hideBreadcrumb, setHideBreadcrumb }}
    >
      {children}
    </PageHeadContext.Provider>
  );
}

export default function PageHead({
  breadcrumb,
}: {
  breadcrumb: BreadcrumbItem[];
}) {
  const { setBreadcrumb } = useContext(PageHeadContext);

  const newVal = JSON.stringify(breadcrumb);

  useEffect(() => {
    setBreadcrumb(breadcrumb);
    // Unset when the page unmounts
    return () => {
      setBreadcrumb([]);
    };
    // eslint-disable-next-line
  }, [newVal, setBreadcrumb]);

  return null;
}
