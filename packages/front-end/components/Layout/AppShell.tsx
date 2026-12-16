import Layout from "./Layout";
import LayoutLite from "./LayoutLite";
import { ROOT_CLASS, useRootClassInsertion } from "./rootState";

export default function AppShell({ lite }: { lite: boolean }) {
  useRootClassInsertion(ROOT_CLASS.shell, true);
  return lite ? <LayoutLite /> : <Layout />;
}
