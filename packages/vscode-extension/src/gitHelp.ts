// Only offer a command for a single concrete path. Never run it or trust an entire share.
export function gitHelp(error:unknown, windows:boolean) {
  const message=String(error);
  if (/spawn(?:Sync)? git ENOENT/i.test(message))
    return {message:'Git was not found. Install Git and restart VS Code.',download:true};
  if (!/detected dubious ownership/i.test(message)) return;
  const repo=message.match(/ownership in repository at '([^'\r\n]+)'/i)?.[1];
  const candidate=message.match(/git config --global --add safe\.directory '([^'\r\n]+)'/)?.[1];
  const expected=windows && repo?.startsWith('//') ? '%(prefix)/'+repo : repo;
  const safe=repo && /^(?:[a-z]:\/|\/)/i.test(repo) && !/[*\x00-\x1f‘’“”]/.test(repo)
    && candidate===expected && (!windows || !repo.startsWith('//') || repo.split('/').length>=5);
  return {
    message:'Git blocked this folder. Run git status and verify ownership before trusting this repository.',
    command:safe ? "git config --global --add safe.directory '"+candidate+"'" : undefined,
  };
}
