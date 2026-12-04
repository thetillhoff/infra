# How to check the status of the ZFS pools
```
zpool status

zfs list # list filesystems
zpool list # list pools
zpool status <poolname> # get status of pool
zpool scrub <poolname> # start scrubbing process manually (integrity validation)
```

# Deleted files do not free space at once

The weekly snapshots (`files/zfs-weekly-snapshot.sh`) hold a deleted file until the last snapshot that contains it is gone.

```
zfs list -o space -r <poolname>      # USEDSNAP: space that only snapshots hold
zfs destroy -rnv <poolname>@%        # dry run: space that removal of all snapshots frees
```

# Example pod configuration with ZFS and Kubernetes `hostPath`
```
apiVersion: v1
kind: Pod
metadata:
  name: test-pd
spec:
  containers:
  - image: registry.k8s.io/test-webserver
    name: test-container
    volumeMounts:
    - mountPath: /test-pd
      name: test-volume
  volumes:
  - name: test-volume
    hostPath:
      path: /mnt/hot/test
      type: DirectoryOrCreate
```
