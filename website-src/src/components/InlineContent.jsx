/**
 * Renders inline content from the JSON files under `src/content/`: a plain
 * string, or an array of inline nodes. A node is a string or one of
 * `{ code }`, `{ strong }`, `{ pr }`, `{ issue }` and
 * `{ link: { href, content, external } }`. `repo` is the GitHub repository
 * URL that `pr` and `issue` nodes link into.
 */
export default function InlineContent({ content, repo }) {
  if (typeof content === "string") return content;
  return content.map((node, i) => renderNode(node, i, repo));
}

function renderNode(node, key, repo) {
  if (typeof node === "string") return node;
  if ("code" in node) return <code key={key}>{node.code}</code>;
  if ("strong" in node) {
    return (
      <strong key={key}>
        <InlineContent content={node.strong} repo={repo} />
      </strong>
    );
  }
  if ("pr" in node) {
    return (
      <ExternalLink key={key} href={`${repoUrl(repo, node)}/pull/${node.pr}`}>
        {`#${node.pr}`}
      </ExternalLink>
    );
  }
  if ("issue" in node) {
    return (
      <ExternalLink
        key={key}
        href={`${repoUrl(repo, node)}/issues/${node.issue}`}
      >
        {`#${node.issue}`}
      </ExternalLink>
    );
  }
  if ("link" in node) {
    const { href, content, external } = node.link;
    const body = <InlineContent content={content} repo={repo} />;
    return external ? (
      <ExternalLink key={key} href={href}>
        {body}
      </ExternalLink>
    ) : (
      <a key={key} href={href}>
        {body}
      </a>
    );
  }
  throw new Error(`Unknown inline node: ${JSON.stringify(node)}`);
}

function repoUrl(repo, node) {
  if (!repo) {
    throw new Error(`No repo to link ${JSON.stringify(node)} into`);
  }
  return repo;
}

function ExternalLink({ href, children }) {
  return (
    <a href={href} target="_blank" rel="noopener noreferrer">
      {children}
    </a>
  );
}
