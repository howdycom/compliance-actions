require 'yaml'
require 'json'

def action_steps(data)
  if data.key?('jobs')
    data.fetch('jobs').values.flat_map do |job|
      [job, *job.fetch('steps', [])]
    end.compact
  else
    data.fetch('runs').fetch('steps', [])
  end
end

def pinned?(reference)
  reference.match?(%r{\A(?:\./|\$/)[^@]+\z}) ||
    reference.match?(%r{\A[^/@]+/[^@]+@[a-fA-F0-9]{40}\z}) ||
    reference.match?(%r{\Adocker://[^@]+@sha256:[a-fA-F0-9]{64}\z})
end

def policy_violations(steps, source, policy)
  violations = []
  if policy.fetch('forbidden-text', []).any? { |text| source.include?(text) }
    violations << 'Disallowed text in automation source'
  end
  steps.each do |step|
    next unless step.key?('uses')

    reference = step['uses']
    unless reference.is_a?(String) && pinned?(reference)
      violations << 'Unpinned action or workflow reference'
      next
    end

    action = reference.split('@', 2).first
    settings = step.fetch('with', {})
    if settings.key?('credentials_json') && action == 'google-github-actions/auth'
      violations << 'Static credential input is prohibited'
    end
    policy.fetch('action-inputs', {}).fetch(action, {}).each do |key, accepted|
      unless accepted.include?(settings[key])
        violations << 'Action input does not match caller policy'
      end
    end
  end
  violations.uniq
end

def load_policy
  path = ENV.fetch('POLICY_PATH', '')
  policy = path.empty? ? {} : JSON.parse(File.read(path))
  unless policy.is_a?(Hash) && (policy.keys - ['action-inputs', 'forbidden-text']).empty?
    raise ArgumentError
  end
  literals = policy.fetch('forbidden-text', [])
  inputs = policy.fetch('action-inputs', {})
  unless literals.is_a?(Array) && literals.all? { |text| text.is_a?(String) && !text.empty? } &&
         inputs.is_a?(Hash) && inputs.values.all? { |rules|
           rules.is_a?(Hash) && rules.values.all? { |allowed| allowed.is_a?(Array) && !allowed.empty? && !allowed.include?(nil) }
         }
    raise ArgumentError
  end
  policy
end

begin
  policy = load_policy
rescue ArgumentError, JSON::ParserError, SystemCallError
  warn 'Supply-chain policy cannot be read or is invalid.'
  exit 1
end

paths = Dir.glob(['.github/workflows/*.{yml,yaml}', '**/action.{yml,yaml}']).uniq.sort
if paths.empty?
  warn 'No workflow or action manifests found.'
  exit 1
end

passed = true
paths.each do |path|
  begin
    source = File.read(path)
    data = YAML.safe_load(source, aliases: true)
    violations = policy_violations(action_steps(data), source, policy)
    violations.each { |violation| warn "#{violation} in #{path.inspect}." }
    passed = false unless violations.empty?
  rescue KeyError, NoMethodError, Psych::Exception
    warn "Could not validate workflow references in #{path.inspect}."
    passed = false
  end
end
exit(passed ? 0 : 1)
