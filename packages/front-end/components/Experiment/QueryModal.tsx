import { FC } from "react";
import { QueryLanguage } from "shared/types/datasource";
import ModalStandard from "@/ui/Modal/Patterns/ModalStandard";
import Code from "@/components/SyntaxHighlighting/Code";

const QueryModal: FC<{
  queries: string[];
  language: QueryLanguage;
  close: () => void;
}> = ({ queries, language, close }) => {
  return (
    <ModalStandard
      trackingEventModalType=""
      close={close}
      header="View Query"
      open={true}
      size="max"
      fillOnPhone
      closeCta="Close"
    >
      {queries.map((query, i) => (
        <Code language={language} key={i} code={query} />
      ))}
    </ModalStandard>
  );
};

export default QueryModal;
