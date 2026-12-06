// Run only through the CLI's macOS administrator authorization flow.
// This helper accepts no paths or commands and never executes another process.
#include <sys/acl.h>
#include <sys/stat.h>
#include <fcntl.h>
#include <pwd.h>
#include <unistd.h>

#include <cerrno>
#include <cstdio>
#include <cstring>
#include <limits>

namespace {
struct Directories {
  int fd[7] = {-1, -1, -1, -1, -1, -1, -1};
  ~Directories() {
    for (int value : fd) if (value >= 0) close(value);
  }
};

int fail(const char* code, const char* stage, int error = 0) {
  // All strings are fixed literals; paths and account details are not logged.
  fprintf(stderr, "{\"ok\":false,\"code\":\"%s\",\"stage\":\"%s\",\"errno\":%d}\n",
          code, stage, error);
  return 1;
}

bool parseId(const char* text, unsigned long long maximum, unsigned long long& value) {
  if (!text || !*text) return false;
  value = 0;
  for (const unsigned char* p = reinterpret_cast<const unsigned char*>(text); *p; ++p) {
    if (*p < '0' || *p > '9') return false;
    const unsigned int digit = *p - '0';
    if (value > (maximum - digit) / 10) return false;
    value = value * 10 + digit;
  }
  return true;
}

bool hasNoExtendedAcl(int fd) {
  acl_t acl = acl_get_fd_np(fd, ACL_TYPE_EXTENDED);
  // Darwin reports ENOENT when this already-open directory has no ACL.
  // Permission, invalid-descriptor, and unsupported-filesystem errors fail closed.
  if (!acl) return errno == ENOENT;
  acl_entry_t entry;
  const int result = acl_get_entry(acl, ACL_FIRST_ENTRY, &entry);
  const int error = errno;
  acl_free(acl);
  // Darwin returns -1 with EINVAL when an ACL has no entries.
  return result == -1 && error == EINVAL;
}

bool trustedRootDirectory(int fd) {
  struct stat info {};
  return fstat(fd, &info) == 0 && S_ISDIR(info.st_mode) && info.st_uid == 0
      && (info.st_mode & (S_IWGRP | S_IWOTH)) == 0 && hasNoExtendedAcl(fd);
}

int openDirectory(int parent, const char* name) {
  return openat(parent, name, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
}

// For a user-owned ancestor, even mkdir runs as that user. Otherwise a user
// could swap the newly created root directory with a different root-owned
// directory before openat, and trick the helper into transferring ownership.
int makeDirectory(int parent, const char* name, bool trustedAncestors, uid_t uid, gid_t gid) {
  if (trustedAncestors) return mkdirat(parent, name, 0755);
  const gid_t savedGroup = getegid();
  if (setegid(gid) != 0) return -1;
  if (seteuid(uid) != 0) {
    const int error = errno;
    if (setegid(savedGroup) != 0) _exit(1);
    errno = error;
    return -1;
  }
  const int result = mkdirat(parent, name, 0755);
  const int error = errno;
  // Restoration failure must stop before any further filesystem operation.
  if (seteuid(0) != 0 || setegid(savedGroup) != 0) _exit(1);
  errno = error;
  return result;
}
} // namespace

int main(int argc, char** argv) {
  unsigned long long parsedUid = 0, parsedGid = 0;
  if (argc != 4 || strcmp(argv[1], "--prepare-ofx") != 0
      || !parseId(argv[2], std::numeric_limits<uid_t>::max(), parsedUid)
      || !parseId(argv[3], std::numeric_limits<gid_t>::max(), parsedGid)
      || parsedUid < 501 || parsedGid == 0) {
    return fail("invalid_arguments", "arguments");
  }
  const uid_t uid = static_cast<uid_t>(parsedUid);
  const gid_t gid = static_cast<gid_t>(parsedGid);
  const passwd* account = getpwuid(uid);
  if (!account || account->pw_uid != uid || account->pw_gid != gid
      || !account->pw_name || account->pw_name[0] == '_') {
    return fail("invalid_user", "account");
  }
  if (getuid() != 0 || geteuid() != 0) return fail("administrator_required", "authorization");
  umask(022);

  Directories directories;
  directories.fd[0] = open("/", O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
  if (directories.fd[0] < 0 || !trustedRootDirectory(directories.fd[0])) {
    return fail("unsafe_parent", "root", errno);
  }
  const char* const names[] = {
    "Library", "OFX", "Plugins", "HotionHarness.ofx.bundle", "Contents", "MacOS"
  };
  bool trustedAncestors = true;
  for (int i = 0; i < 6; ++i) {
    const int parent = directories.fd[i];
    int child = openDirectory(parent, names[i]);
    if (child < 0 && errno == ENOENT && i != 0) {
      if (makeDirectory(parent, names[i], trustedAncestors, uid, gid) != 0 && errno != EEXIST) {
        return fail("create_directory_failed", names[i], errno);
      }
      child = openDirectory(parent, names[i]);
    }
    if (child < 0) return fail("open_directory_failed", names[i], errno);
    directories.fd[i + 1] = child;
    struct stat info {};
    if (fstat(child, &info) != 0) return fail("inspect_directory_failed", names[i], errno);

    if (i < 3) {
      // /Library, /Library/OFX and Plugins remain root-owned and are not chmod/chowned.
      if (!trustedRootDirectory(child)) return fail("unsafe_parent", names[i]);
    } else if (info.st_uid == 0) {
      if (!trustedAncestors || !trustedRootDirectory(child)) {
        return fail("unsafe_bundle_ownership", names[i]);
      }
    } else if (info.st_uid == uid) {
      trustedAncestors = false;
    } else {
      return fail("different_bundle_owner", names[i]);
    }
  }

  // Pin every directory first; release ownership from leaves upwards. No root
  // descendant is exposed through a newly user-writable ancestor. Directory
  // hard links and symlinks cannot redirect these descriptor-based operations.
  for (int i = 6; i >= 4; --i) {
    if (fchmod(directories.fd[i], 0755) != 0) {
      return fail("set_permissions_failed", names[i - 1], errno);
    }
    if (fchown(directories.fd[i], uid, gid) != 0) {
      return fail("set_owner_failed", names[i - 1], errno);
    }
  }
  puts("{\"ok\":true,\"action\":\"prepare-ofx\"}");
  return 0;
}
