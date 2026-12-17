/**
 * Documentation page. Ported from the legacy
 * `renderDocsPage()` in website/index.html. The wording lives in
 * `src/content/docs.json` as sections of typed blocks; this file only maps
 * them onto markup. Presentation relies on the shared `.prose-asm` styles.
 */
import DocsToc from "../components/DocsToc.jsx";
import InlineContent from "../components/InlineContent.jsx";
import docs from "../content/docs.json";

export default function DocsPage() {
  return (
    <div className="lg:flex lg:items-start lg:gap-8">
      <DocsToc />
      <article className="mx-auto max-w-[820px] py-6 prose-asm min-w-0 flex-1">
        <h1>{docs.title}</h1>

        {docs.sections.map((section) => (
          <section key={section.id} id={section.id} className="doc-section">
            <h2>
              <InlineContent content={section.heading} />
            </h2>
            {section.blocks.map((block, i) => (
              <Block key={i} block={block} />
            ))}
          </section>
        ))}
      </article>
    </div>
  );
}

function Block({ block }) {
  switch (block.type) {
    case "h3":
      return (
        <h3>
          <InlineContent content={block.text} />
        </h3>
      );
    case "p":
      return (
        <p>
          <InlineContent content={block.content} />
        </p>
      );
    case "code":
      return <CodeBlock>{block.text}</CodeBlock>;
    case "ol":
    case "ul": {
      const List = block.type;
      return (
        <List>
          {block.items.map((item, i) => (
            <li key={i}>
              <InlineContent content={item} />
            </li>
          ))}
        </List>
      );
    }
    case "command-table":
      return (
        <Table head={block.head}>
          {block.rows.map((row, i) => (
            <Row key={i} {...row} />
          ))}
        </Table>
      );
    case "flag-table":
      return <FlagTable head={block.head} rows={block.rows} />;
    case "field-table":
      return (
        <Table head={block.head}>
          {block.rows.map((row, i) => (
            <FieldRow key={i} {...row} />
          ))}
        </Table>
      );
    case "tool-table":
      return (
        <Table head={block.head}>
          {block.rows.map((row, i) => (
            <ToolRow key={i} {...row} />
          ))}
        </Table>
      );
    case "key-table":
      return (
        <Table head={block.head}>
          {block.rows.map((row, i) => (
            <KeyRow key={i} {...row} />
          ))}
        </Table>
      );
    case "table":
      return (
        <Table head={block.head}>
          {block.rows.map((cells, i) => (
            <tr key={i}>
              {cells.map((cell, j) => (
                <td key={j}>
                  <InlineContent content={cell} />
                </td>
              ))}
            </tr>
          ))}
        </Table>
      );
    default:
      throw new Error(`Unknown docs block type: ${block.type}`);
  }
}

function Table({ head, children }) {
  return (
    <table>
      <thead>
        <tr>
          {head.map((label, i) => (
            <th key={i}>
              <InlineContent content={label} />
            </th>
          ))}
        </tr>
      </thead>
      <tbody>{children}</tbody>
    </table>
  );
}

function Row({ cmd, desc }) {
  return (
    <tr>
      <td>
        <code>{cmd}</code>
      </td>
      <td>
        <InlineContent content={desc} />
      </td>
    </tr>
  );
}

function FlagTable({ head, rows }) {
  return (
    <Table head={head}>
      {rows.map(({ flag, desc }) => (
        <tr key={flag}>
          <td>
            <code>{flag}</code>
          </td>
          <td>
            <InlineContent content={desc} />
          </td>
        </tr>
      ))}
    </Table>
  );
}

function FieldRow({ name, req, desc }) {
  return (
    <tr>
      <td>
        <code>{name}</code>
      </td>
      <td>
        <InlineContent content={req} />
      </td>
      <td>
        <InlineContent content={desc} />
      </td>
    </tr>
  );
}

function ToolRow({ tool, g, p, note }) {
  return (
    <tr>
      <td>
        {tool}
        {note ? ` — ${note}` : null}
      </td>
      <td>
        <code>{g}</code>
      </td>
      <td>
        <code>{p}</code>
      </td>
    </tr>
  );
}

function KeyRow({ k, a }) {
  return (
    <tr>
      <td>
        <code>{k}</code>
      </td>
      <td>
        <InlineContent content={a} />
      </td>
    </tr>
  );
}

function CodeBlock({ children }) {
  return (
    <pre>
      <code>{children}</code>
    </pre>
  );
}
