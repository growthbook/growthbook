import Layout from "./Layout";
import TopNav from "./TopNav";
import { ROOT_CLASS, useRootClassInsertion } from "./rootState";

export default function AppShell({ lite }: { lite: boolean }) {
  useRootClassInsertion(ROOT_CLASS.shell, true);
  return lite ? <TopNav showNotices={false} pageTitle="Setup" /> : <Layout />;
}
