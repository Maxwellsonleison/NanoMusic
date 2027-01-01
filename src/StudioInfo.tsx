import { useRef, useState } from "react";
import "./StudioInfo.css";

declare const __NANOMUSIC_LOCAL_TERMS__: string;
const terms = __NANOMUSIC_LOCAL_TERMS__.trim();
const [notice, ...sections] = terms.split(/\r?\n(?=[一二]、)/);
const documents = sections.length === 2 ? sections : [terms];

export default function StudioInfo({ language }: { language: string }) {
  const en = language === "en";
  const dialog = useRef<HTMLDialogElement>(null);
  const [selected, setSelected] = useState(0);
  const titles = documents.length === 1
    ? [en ? "Terms and privacy (Chinese)" : "协议与隐私说明"]
    : en ? ["Terms of use (Chinese)", "Privacy notice (Chinese)"] : ["软件使用协议", "个人信息收集与处理许可声明"];

  function openDocument(index: number) {
    setSelected(index);
    dialog.current?.showModal();
  }

  return (
    <>
      <div className="setting-row studio-info">
        <span className="studio-signature">
          <span className="studio-initials" aria-hidden="true">FS</span>
          <span>
            <strong>Fourth Studio</strong>
            <small>{en ? "Design and development of NanoMusic" : "NanoMusic 设计与开发团队"}</small>
          </span>
        </span>
        {terms && (
          <div className="studio-documents">
            {titles.map((title, index) => (
              <button type="button" key={title} aria-haspopup="dialog" onClick={() => openDocument(index)}>{title}</button>
            ))}
          </div>
        )}
      </div>
      {terms && (
        <dialog ref={dialog} className="studio-document" aria-labelledby="studio-document-title">
          <header>
            <strong id="studio-document-title">{titles[selected]}</strong>
            <button type="button" className="secondary-button" onClick={() => dialog.current?.close()}>{en ? "Close" : "关闭"}</button>
          </header>
          <article key={selected} tabIndex={0} lang="zh-CN">
            {documents.length === 2 && notice && <div>{notice}</div>}
            {documents[selected].split(/\r?\n\r?\n/).map((section) => {
              const [heading, ...lines] = section.split(/\r?\n/);
              return <section key={heading}><strong>{heading}</strong>{lines.map(line => <p key={line}>{line}</p>)}</section>;
            })}
          </article>
        </dialog>
      )}
    </>
  );
}
