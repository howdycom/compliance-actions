require 'yaml'

def references(path)
  data = YAML.safe_load(File.read(path), aliases: true)
  if data.key?('jobs')
    data.fetch('jobs').values.flat_map do |job|
      [job['uses'], *job.fetch('steps', []).map { |step| step['uses'] }]
    end.compact
  else
    data.fetch('runs').fetch('steps', []).map { |step| step['uses'] }.compact
  end
end

def pinned?(reference)
  reference.match?(%r{\A(?:\./|\$/)[^@]+\z}) ||
    reference.match?(%r{\A[^/@]+/[^@]+@[a-fA-F0-9]{40}\z}) ||
    reference.match?(%r{\Adocker://[^@]+@sha256:[a-fA-F0-9]{64}\z})
end

paths = Dir.glob(['.github/workflows/*.{yml,yaml}', '**/action.{yml,yaml}']).uniq.sort
if paths.empty?
  warn 'No workflow or action manifests found.'
  exit 1
end

passed = true
paths.each do |path|
  begin
    next if references(path).all? { |reference| pinned?(reference) }

    warn "Unpinned action or workflow reference in #{path.inspect}."
    passed = false
  rescue KeyError, NoMethodError, Psych::Exception
    warn "Could not validate workflow references in #{path.inspect}."
    passed = false
  end
end
exit(passed ? 0 : 1)
