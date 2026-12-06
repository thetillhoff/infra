# Variables
PLAYBOOK ?= blackhole.yaml
# TAGS=stash runs only the roles with that tag.
ANSIBLE_PLAYBOOK_CMD = ansible-playbook $(PLAYBOOK) -i inventory.yaml $(if $(TAGS),--tags $(TAGS))
# SOPS_AGE_KEY_FILE comes from `eval "$(task configure-env)"` (repo root) — mounted so
# community.sops can decrypt host_vars. Set it before running the docker-* targets.
DOCKER_RUN = docker run --rm -it -v $(HOME)/.ssh:/root/.ssh:ro -v $(CURDIR):/app -w /app -v $(SOPS_AGE_KEY_FILE):/age.key:ro -e SOPS_AGE_KEY_FILE=/age.key --privileged ansible

.PHONY: help run check lint docker-build docker-run docker-check docker-lint sprites sprites-upload

.DEFAULT_GOAL := help

help: ## Display this help message
	@awk 'BEGIN {FS = ":.*##"; printf "\nUsage:\n  make <target>\n\nTargets:\n"} /^[a-zA-Z_-]+:.*?##/ { printf "  %-15s %s\n", $$1, $$2 }' $(MAKEFILE_LIST)

##@ Execution

run: ## Run the ansible playbook (TAGS=stash for Stash only)
	$(ANSIBLE_PLAYBOOK_CMD) -b

check: ## Dry-run playbook execution
	$(ANSIBLE_PLAYBOOK_CMD) -b --check

##@ Validation

lint: ## Run syntax check and ansible-lint
	$(ANSIBLE_PLAYBOOK_CMD) --syntax-check
	@command -v ansible-lint >/dev/null 2>&1 || { echo "ansible-lint not found. Install with: pip install ansible-lint"; exit 1; }
	ansible-lint $(PLAYBOOK)

##@ Docker

docker-build: ## Build ansible container image
	docker build -t ansible .

docker-run: ## Run playbook inside container
	$(DOCKER_RUN) $(ANSIBLE_PLAYBOOK_CMD) -b

docker-check: ## Dry-run playbook inside container
	$(DOCKER_RUN) $(ANSIBLE_PLAYBOOK_CMD) -b --check

docker-lint: ## Run syntax check and ansible-lint inside container
	$(DOCKER_RUN) $(ANSIBLE_PLAYBOOK_CMD) --syntax-check
	$(DOCKER_RUN) ansible-lint $(PLAYBOOK)

docker-debug: ## Debug container
	$(DOCKER_RUN) sh

##@ Stash

sprites: ## Make the missing Stash sprites on this machine (LIMIT=10 for a test)
	roles/stash/files/external-sprites/run.sh generate

sprites-upload: ## Copy the made sprites to blackhole
	roles/stash/files/external-sprites/run.sh upload
